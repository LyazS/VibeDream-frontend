import { ref } from 'vue'
import { isTextAsset } from '@/core/asset/types'
import { withLibraryNameReservation, withProjectLibraryLock } from '@/core/directory/libraryLock'
import { globalMetaFileManager } from '@/core/managers/media/globalMetaFileManager'
import type { ModuleRegistry } from '@/core/modules/ModuleRegistry'
import { MODULE_NAMES } from '@/core/modules/ModuleRegistry'
import type { UnifiedDirectoryModule } from '@/core/modules/UnifiedDirectoryModule'
import type { AssetModule } from '@/core/modules/AssetModule'
import { generateTextAssetId } from '@/core/utils/idGenerator'
import { textAssetRepository } from '@/core/text-assets/TextAssetRepository'
import {
  TEXT_FILE_DEFINITIONS,
  resolveCreateTextFileName,
  validateTextAssetFileName,
  type TextFileExtension,
} from '@/core/text-assets/textFileDefinitions'
import {
  createTextLibraryAssetData,
  type TextLibraryAssetData,
  type TextContentStatus,
} from '@/core/text-assets/types'

export interface CreateTextAssetRequest {
  name: string
  ext: TextFileExtension
  parentDirectoryId: string
  /** 初始正文。省略时使用扩展名对应的空模板。 */
  content?: string
}

export type CreateTextAssetResult =
  | { success: true; asset: TextLibraryAssetData }
  | { success: false; error: string; code: string }

export type TextContentResult =
  | { success: true; content: string }
  | { success: false; error: string; code: string }

export type SaveTextContentResult = { success: true } | { success: false; error: string }

class TextAssetOperationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'TextAssetOperationError'
  }
}

function failure(
  error: unknown,
  fallback: string,
): { success: false; error: string; code: string } {
  if (error instanceof TextAssetOperationError) {
    return { success: false, error: error.message, code: error.code }
  }
  return {
    success: false,
    error: error instanceof Error ? error.message : fallback,
    code: 'persistence_failed',
  }
}

export function createUnifiedTextAssetModule(registry: ModuleRegistry) {
  const assetModule = registry.get<AssetModule>(MODULE_NAMES.ASSET)
  const directoryModule = registry.get<UnifiedDirectoryModule>(MODULE_NAMES.DIRECTORY)

  const editorAssetId = ref<string | null>(null)
  const contentLoads = new Map<string, Promise<TextContentResult>>()

  function getTextAsset(assetId: string | null): TextLibraryAssetData | undefined {
    const asset = assetModule.getAsset(assetId)
    return isTextAsset(asset) ? asset : undefined
  }

  function setContentStatus(
    asset: TextLibraryAssetData,
    status: TextContentStatus,
    errorMessage?: string,
  ): void {
    asset.runtime.contentStatus = status
    if (errorMessage === undefined) delete asset.runtime.errorMessage
    else asset.runtime.errorMessage = errorMessage
  }

  /**
   * 在工程素材库锁内创建正文与 Meta，任一提交步骤失败时清理本次创建的文件和内存条目。
   */
  async function createTextAsset(request: CreateTextAssetRequest): Promise<CreateTextAssetResult> {
    const resolution = resolveCreateTextFileName(request.name, request.ext)
    if (!resolution.ok) {
      return { success: false, error: resolution.error, code: resolution.code }
    }

    const context = globalMetaFileManager.captureContext()
    const projectId = context.projectId
    if (!projectId) {
      return { success: false, error: '工程未加载', code: 'workspace_changed' }
    }
    const options = {
      workspaceKey: context.workspaceKey ?? null,
      assertActive: context.assertActive,
    }

    return withProjectLibraryLock(
      { projectId, workspaceKey: context.workspaceKey ?? null },
      async (lockContext) => {
        let asset: TextLibraryAssetData | undefined
        let contentWritten = false
        let metaWritten = false
        let added = false

        try {
          context.assertActive?.()
          if (globalMetaFileManager.currentProjectId !== projectId) {
            throw new TextAssetOperationError('workspace_changed', '工程已切换')
          }
          if (!directoryModule.getDirectory(request.parentDirectoryId)) {
            throw new TextAssetOperationError('directory_not_found', '目标文件夹不存在')
          }

          const validation = directoryModule.validateLibraryItemName(
            resolution.name,
            request.parentDirectoryId,
          )
          if (!validation.ok) {
            throw new TextAssetOperationError(validation.code, validation.error)
          }

          return await withLibraryNameReservation(
            projectId,
            request.parentDirectoryId,
            validation.normalizedName,
            async () => {
              const createdAsset = createTextLibraryAssetData(
                generateTextAssetId(),
                validation.normalizedName,
                request.ext,
                request.parentDirectoryId,
              )
              asset = createdAsset

              await textAssetRepository.writeContent(
                projectId,
                createdAsset,
                request.content ?? TEXT_FILE_DEFINITIONS[request.ext].defaultContent,
                options,
              )
              contentWritten = true
              context.assertActive?.()

              const saved = await globalMetaFileManager
                .saveMetaFile(createdAsset, context)
                .catch(() => false)
              if (!saved) {
                throw new TextAssetOperationError('persistence_failed', '保存 Meta 文件失败')
              }
              metaWritten = true
              context.assertActive?.()

              assetModule.addAsset(createdAsset)
              added = true

              return { success: true as const, asset: createdAsset }
            },
          )
        } catch (error) {
          // 已登记的资产由统一资产删除流程同时清理正文和 Meta。
          if (added && asset) {
            await assetModule.removeAssetInLock(asset.id, lockContext).catch((cleanupError) => {
              console.warn('创建文本文件失败后清理资产失败', cleanupError)
            })
          } else if (asset) {
            if (contentWritten) {
              await textAssetRepository
                .deleteContent(projectId, asset, options)
                .catch(() => undefined)
            }
            if (metaWritten) {
              await textAssetRepository
                .deleteMetaFile(projectId, asset.id, options)
                .catch(() => undefined)
            }
          }
          return failure(error, '创建文本文件失败')
        }
      },
    )
  }

  /**
   * 按需读取正文。属性区与编辑器共用同一份会话缓存。
   */
  function ensureTextContent(assetId: string, force = false): Promise<TextContentResult> {
    const asset = getTextAsset(assetId)
    if (!asset) {
      return Promise.resolve({ success: false, error: '文本资产不存在', code: 'item_not_found' })
    }
    if (!force && asset.runtime.contentStatus === 'ready' && asset.runtime.content !== null) {
      return Promise.resolve({ success: true, content: asset.runtime.content })
    }

    const pending = contentLoads.get(assetId)
    if (pending) return pending

    const context = globalMetaFileManager.contextForAsset(asset)
    const projectId = context.projectId
    const load = (async (): Promise<TextContentResult> => {
      setContentStatus(asset, 'loading')
      try {
        context.assertActive?.()
        const exists = await textAssetRepository.contentExists(projectId, asset)
        context.assertActive?.()
        if (!exists) {
          setContentStatus(asset, 'missing', '正文文件缺失')
          return { success: false, error: '正文文件缺失', code: 'missing' }
        }

        const content = await textAssetRepository.readContent(projectId, asset)
        context.assertActive?.()
        asset.runtime.content = content
        setContentStatus(asset, 'ready')
        return { success: true, content }
      } catch (error) {
        const message = error instanceof Error ? error.message : '读取正文失败'
        if (getTextAsset(assetId) === asset) setContentStatus(asset, 'error', message)
        return { success: false, error: message, code: 'read_failed' }
      } finally {
        contentLoads.delete(assetId)
      }
    })()

    contentLoads.set(assetId, load)
    return load
  }

  /**
   * 显式保存正文。内容写入成功后更新会话缓存和更新时间，再刷新 Meta。
   */
  async function saveTextContent(assetId: string, content: string): Promise<SaveTextContentResult> {
    const asset = getTextAsset(assetId)
    if (!asset) return { success: false, error: '文本资产不存在' }

    const context = globalMetaFileManager.contextForAsset(asset)
    const projectId = context.projectId
    const scope = { projectId, workspaceKey: context.workspaceKey ?? null }

    try {
      return await withProjectLibraryLock(scope, async () => {
        // 等待锁期间资产可能已被删除或工程已切换。
        const activeAsset = getTextAsset(assetId)
        if (!activeAsset || activeAsset !== asset) {
          return { success: false, error: '文本资产已删除或工程已切换' }
        }
        context.assertActive?.()
        if (globalMetaFileManager.currentProjectId !== projectId) {
          return { success: false, error: '工程已切换' }
        }

        const hadContent = activeAsset.runtime.content !== null
        setContentStatus(activeAsset, 'saving')
        try {
          globalMetaFileManager.assertAssetActive(activeAsset)
          await textAssetRepository.writeContent(projectId, activeAsset, content, {
            workspaceKey: context.workspaceKey ?? null,
            assertActive: context.assertActive,
          })
          context.assertActive?.()
          if (getTextAsset(assetId) !== activeAsset) {
            await textAssetRepository
              .deleteContent(projectId, activeAsset, {
                workspaceKey: context.workspaceKey ?? null,
                assertActive: context.assertActive,
              })
              .catch(() => undefined)
            return { success: false, error: '保存期间文本资产已被删除' }
          }

          activeAsset.runtime.content = content
          activeAsset.updatedAt = new Date().toISOString()
          setContentStatus(activeAsset, 'ready')

          const metaSaved = await globalMetaFileManager
            .saveMetaFile(activeAsset, context)
            .catch(() => false)
          if (!metaSaved) {
            console.warn('[TextAsset] 正文已保存，但 Meta 更新时间写入失败', activeAsset.id)
          }
          return { success: true }
        } catch (error) {
          const message = error instanceof Error ? error.message : '保存正文失败'
          if (getTextAsset(assetId) === activeAsset) {
            if (hadContent) setContentStatus(activeAsset, 'ready')
            else setContentStatus(activeAsset, 'error', message)
          }
          return { success: false, error: message }
        }
      })
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : '保存正文失败',
      }
    }
  }

  function openTextEditor(assetId: string): boolean {
    if (!getTextAsset(assetId)) return false
    editorAssetId.value = assetId
    return true
  }

  function closeTextEditor(): void {
    editorAssetId.value = null
  }

  assetModule.registerAssetKindHandler('text', {
    normalizeName: (asset, input) => {
      if (!isTextAsset(asset)) {
        return { ok: false, error: '文本资产类型无效', code: 'invalid_asset_kind' }
      }
      const resolved = validateTextAssetFileName(input, asset.ext)
      return resolved.ok
        ? { ok: true, normalizedName: resolved.name }
        : { ok: false, error: resolved.error, code: resolved.code }
    },
    cleanupRuntime: async (asset) => {
      if (!isTextAsset(asset)) return
      if (editorAssetId.value === asset.id) editorAssetId.value = null
      contentLoads.delete(asset.id)
      asset.runtime.content = null
      setContentStatus(asset, 'idle')
    },
  })

  return {
    editorAssetId,
    getTextAsset,
    createTextAsset,
    ensureTextContent,
    saveTextContent,
    openTextEditor,
    closeTextEditor,
  }
}

export type UnifiedTextAssetModule = ReturnType<typeof createUnifiedTextAssetModule>

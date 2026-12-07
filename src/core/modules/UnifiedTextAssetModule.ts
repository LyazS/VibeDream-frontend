import { ref } from 'vue'
import { isTextAsset } from '@/core/asset/types'
import { assetRuntimeStore } from '@/core/asset/runtimeStore'
import { AssetOperationError, assetPersistenceService } from '@/core/asset/persistence'
import type { ModuleRegistry } from '@/core/modules/ModuleRegistry'
import { MODULE_NAMES } from '@/core/modules/ModuleRegistry'
import type { UnifiedDirectoryModule } from '@/core/modules/UnifiedDirectoryModule'
import type { AssetModule } from '@/core/modules/AssetModule'
import {
  TEXT_FILE_DEFINITIONS,
  resolveCreateTextFileName,
  validateTextAssetFileName,
  type TextFileExtension,
} from '@/core/text-assets/textFileDefinitions'
import type { TextLibraryAssetData } from '@/core/text-assets/types'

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
  | {
      success: true
      content: string
      /** 内容版本：写回时作为 `expectedRevision` 传给保存接口。 */
      revision: string
    }
  | { success: false; error: string; code: string }

export type SaveTextContentResult =
  | { success: true; revision: string }
  | { success: false; error: string }

function failure(
  error: unknown,
  fallback: string,
): { success: false; error: string; code: string } {
  if (error instanceof AssetOperationError) {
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

  function getTextAsset(assetId: string | null): TextLibraryAssetData | undefined {
    const asset = assetModule.getAsset(assetId)
    return isTextAsset(asset) ? asset : undefined
  }

  /**
   * 文本正文由统一持久化服务写入 assets/，正文不进入资产的深层响应式对象，
   * 也不进入任何框架层缓存。
   */
  async function createTextAsset(request: CreateTextAssetRequest): Promise<CreateTextAssetResult> {
    const resolution = resolveCreateTextFileName(request.name, request.ext)
    if (!resolution.ok) {
      return { success: false, error: resolution.error, code: resolution.code }
    }
    if (!directoryModule.getDirectory(request.parentDirectoryId)) {
      return { success: false, error: '目标文件夹不存在', code: 'directory_not_found' }
    }

    try {
      const asset = await assetPersistenceService.createTextAsset({
        name: resolution.name,
        ext: request.ext,
        parentDirectoryId: request.parentDirectoryId,
        content: request.content ?? TEXT_FILE_DEFINITIONS[request.ext].defaultContent,
      })
      return { success: true, asset: asset as TextLibraryAssetData }
    } catch (error) {
      return failure(error, '创建文本文件失败')
    }
  }

  /**
   * 按需读取正文。每次调用都读盘并返回内容版本；调用方持有结果，
   * 框架层不缓存，因此「重新加载」与「重试」天然读到磁盘最新内容。
   */
  async function ensureTextContent(assetId: string): Promise<TextContentResult> {
    const asset = getTextAsset(assetId)
    if (!asset) {
      return { success: false, error: '文本资产不存在', code: 'item_not_found' }
    }

    assetRuntimeStore.setStatus(assetId, 'loading')
    try {
      const result = await assetPersistenceService.readContent(asset)
      if (result.content.kind !== 'text') throw new Error('文本正文不是字符串')
      if (result.revision === null) throw new Error('文本正文缺少内容版本')
      if (getTextAsset(assetId) === asset) assetRuntimeStore.setStatus(assetId, 'ready')
      return { success: true, content: result.content.value, revision: result.revision }
    } catch (error) {
      const code = error instanceof AssetOperationError ? error.code : 'read_failed'
      const missing = code === 'content_missing'
      const message = error instanceof Error ? error.message : '读取正文失败'
      if (getTextAsset(assetId) === asset) {
        assetRuntimeStore.setStatus(assetId, missing ? 'missing' : 'error', message)
      }
      return {
        success: false,
        error: missing ? '正文文件缺失' : message,
        code: missing ? 'missing' : code,
      }
    }
  }

  /**
   * 显式保存正文。持久化服务在素材库锁内写入正文和 Meta；
   * 传入 `expectedRevision` 时若磁盘内容已变化则拒绝写入并返回冲突。
   */
  async function saveTextContent(
    assetId: string,
    content: string,
    options: { expectedRevision?: string | null } = {},
  ): Promise<SaveTextContentResult> {
    const asset = getTextAsset(assetId)
    if (!asset) return { success: false, error: '文本资产不存在' }

    const hadContent = assetRuntimeStore.getState(assetId).contentStatus === 'ready'
    assetRuntimeStore.setStatus(assetId, 'saving')
    try {
      const saved = await assetPersistenceService.saveContent(
        asset,
        { kind: 'text', value: content },
        options,
      )
      if (!saved.revision) throw new Error('文本正文缺少内容版本')
      assetRuntimeStore.setStatus(assetId, 'ready')
      return { success: true, revision: saved.revision }
    } catch (error) {
      const message = error instanceof Error ? error.message : '保存正文失败'
      if (getTextAsset(assetId) === asset) {
        assetRuntimeStore.setStatus(assetId, hadContent ? 'ready' : 'error', message)
      }
      return { success: false, error: message }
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

  assetModule.registerFamilyHandler('text', {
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

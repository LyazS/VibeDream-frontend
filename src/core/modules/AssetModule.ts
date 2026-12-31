import { ref } from 'vue'
import type {
  AssetFamilyId,
  AssetNameUpdateResult,
  AssetRenameResult,
  NameNormalizationResult,
  UnifiedLibraryAssetData,
} from '@/core/asset/types'
import {
  splitLibraryName,
  isValidLibraryDirectoryName,
  getLibraryNameKey,
  normalizeLibraryName,
} from '@/core/directory/libraryName'
import {
  isHoldingProjectLibraryLock,
  withProjectLibraryLock,
  type ProjectLibraryLockContext,
} from '@/core/directory/libraryLock'
import {
  assetPersistenceService,
  type CommitGuard,
  type AssetPersistenceLibrary,
} from '@/core/asset/persistence'
import { assetRuntimeStore } from '@/core/asset/runtimeStore'
import type { ModuleRegistry } from './ModuleRegistry'

/** 基础设施通过明确的生命周期回调接入统一资产集合。 */
export interface AssetLifecycleListener {
  onAssetAdded?: (asset: UnifiedLibraryAssetData) => void
  onAssetRemoving?: (asset: UnifiedLibraryAssetData) => void
  onAssetRemoveFailed?: (asset: UnifiedLibraryAssetData) => void
  onAssetRemoved?: (asset: UnifiedLibraryAssetData) => void
}

export interface AssetFamilyHandler {
  normalizeName?: (asset: UnifiedLibraryAssetData, input: string) => NameNormalizationResult
  cleanupRuntime?: (asset: UnifiedLibraryAssetData) => Promise<void>
}

type AssetNameValidator = (assetId: string, newName: string) => NameNormalizationResult

/**
 * 统一资产模块
 *
 * 素材库所有 Family 的唯一权威集合。Family 特有行为通过 handler 注册，
 * 目录索引与自动保存监听通过生命周期回调接入。
 */
export function createAssetModule(_registry: ModuleRegistry) {
  const assets = ref<UnifiedLibraryAssetData[]>([])
  const familyHandlers = new Map<AssetFamilyId, AssetFamilyHandler>()
  const lifecycleListeners = new Set<AssetLifecycleListener>()
  let assetNameValidator: AssetNameValidator | null = null

  function notifyLifecycle(
    event: keyof AssetLifecycleListener,
    asset: UnifiedLibraryAssetData,
  ): void {
    for (const listener of lifecycleListeners) {
      try {
        listener[event]?.(asset)
      } catch (error) {
        console.warn(`[AssetModule] ${event} 回调失败: ${asset.id}`, error)
      }
    }
  }

  function addAsset(asset: UnifiedLibraryAssetData): void {
    assetPersistenceService.bindAsset(asset)
    const existingIndex = assets.value.findIndex((item) => item.id === asset.id)
    if (existingIndex >= 0) {
      assets.value.splice(existingIndex, 1)
      console.warn(`[AssetModule] 替换已存在的资产: ${asset.id}`)
    }
    assets.value.push(asset)
    notifyLifecycle('onAssetAdded', asset)
    console.log('[AssetModule] 已登记资产', {
      id: asset.id,
      name: asset.name,
      family: asset.family,
      format: asset.format,
    })
  }

  function getAsset(assetId: string | null): UnifiedLibraryAssetData | undefined {
    if (assetId === null) return undefined
    return assets.value.find((asset) => asset.id === assetId)
  }

  function getAllAssets(): UnifiedLibraryAssetData[] {
    return [...assets.value]
  }

  function getAssetsByFamily(family: AssetFamilyId): UnifiedLibraryAssetData[] {
    return assets.value.filter((asset) => asset.family === family && !('unsupported' in asset))
  }

  function setAssetNameValidator(validator: AssetNameValidator): void {
    assetNameValidator = validator
  }

  function registerFamilyHandler(family: AssetFamilyId, handler: AssetFamilyHandler): void {
    familyHandlers.set(family, handler)
  }

  function registerAssetLifecycleListener(listener: AssetLifecycleListener): void {
    lifecycleListeners.add(listener)
  }

  function normalizeAssetName(
    asset: UnifiedLibraryAssetData,
    input: string,
  ): NameNormalizationResult {
    if (!isValidLibraryDirectoryName(input))
      return { ok: false, error: '素材名称无效', code: 'invalid_name' }
    const handler = familyHandlers.get(asset.family)
    if (handler?.normalizeName) {
      return handler.normalizeName(asset, input)
    }

    const normalizedName = normalizeLibraryName(input)
    if (!normalizedName) {
      return { ok: false, error: '素材名称不能为空', code: 'invalid_name' }
    }
    const ext = splitLibraryName(asset.name).extension
    if (splitLibraryName(normalizedName).extension.toLowerCase() !== ext.toLowerCase())
      return { ok: false, code: 'invalid_extension', error: '改名须保留原扩展名' }
    return { ok: true, normalizedName }
  }

  function validateAssetName(assetId: string, newName: string): NameNormalizationResult {
    const asset = getAsset(assetId)
    if (!asset) return { ok: false, error: '素材不存在', code: 'item_not_found' }

    const normalized = normalizeAssetName(asset, newName)
    if (!normalized.ok) return normalized

    if (assetNameValidator) {
      return assetNameValidator(assetId, normalized.normalizedName)
    }

    const duplicate = assets.value.find(
      (item) =>
        item.id !== assetId &&
        item.parentDirectoryId === asset.parentDirectoryId &&
        getLibraryNameKey(item.name) === getLibraryNameKey(normalized.normalizedName),
    )
    if (duplicate) {
      return {
        ok: false,
        error: `当前目录下已存在同名项目“${normalized.normalizedName}”`,
        code: 'duplicate_name',
      }
    }

    return normalized
  }

  function getAssetLibraryLockScope(asset: UnifiedLibraryAssetData | undefined): {
    projectId: string
    workspaceKey: string | null
  } {
    const context = asset
      ? assetPersistenceService.contextForAsset(asset)
      : assetPersistenceService.captureContext()
    return {
      projectId: context.projectId,
      workspaceKey: context.workspaceKey ?? null,
    }
  }

  /** 名称已在内存中更新，Meta 写入串行进入素材库锁并确认资产仍存在。 */
  function persistAssetMetaUnderLock(asset: UnifiedLibraryAssetData): void {
    const scope = getAssetLibraryLockScope(asset)
    void withProjectLibraryLock(scope, async () => {
      if (getAsset(asset.id) !== asset) return
      const saved = await assetPersistenceService.saveMeta(asset)
      if (!saved) console.warn(`[AssetModule] 保存素材名称失败: ${asset.name}`)
    }).catch((error) => {
      console.warn(`[AssetModule] 保存素材名称失败: ${asset.name}`, error)
    })
  }

  function updateAssetName(assetId: string, newName: string): AssetNameUpdateResult {
    const asset = getAsset(assetId)
    if (!asset) return { ok: false, error: '素材不存在', code: 'item_not_found' }

    const validation = validateAssetName(assetId, newName)
    if (!validation.ok) return validation

    asset.name = validation.normalizedName
    persistAssetMetaUnderLock(asset)
    return { ok: true }
  }

  async function renameAsset(
    assetId: string,
    newName: string,
    guard?: CommitGuard,
  ): Promise<AssetRenameResult> {
    guard?.signal?.throwIfAborted()
    const asset = getAsset(assetId)
    if (!asset) {
      return { success: false, error: '素材不存在', code: 'item_not_found' }
    }

    const scope = assetPersistenceService.contextForAsset(asset)
    const previousName = asset.name
    const assertActive = () => {
      guard?.signal?.throwIfAborted()
      scope.assertActive()
      if (getAsset(assetId) !== asset || asset.name !== previousName) throw new Error('素材已变化')
      guard?.beforeCommit?.()
    }
    return withProjectLibraryLock(
      scope,
      async () => {
        assertActive()
        const validation = validateAssetName(assetId, newName)
        if (!validation.ok) {
          return { success: false, error: validation.error, code: validation.code }
        }

        if (guard) {
          // 先提交副本，避免自动保存观察到尚可取消的改名。
          const staged = { ...asset, name: validation.normalizedName }
          const saved = await assetPersistenceService.saveMeta(staged, {
            ...scope,
            assertActive,
            signal: guard.signal,
          })
          if (!saved) {
            assertActive()
            return { success: false, error: '保存素材名称失败', code: 'persistence_failed' }
          }
          scope.assertActive()
          if (getAsset(assetId) === asset && asset.name === previousName) {
            asset.name = staged.name
            asset.updatedAt = staged.updatedAt
          }
          return { success: true }
        }
        asset.name = validation.normalizedName
        const persisted = await assetPersistenceService.saveMeta(asset).catch(() => false)
        if (persisted) {
          return { success: true }
        }

        if (getAsset(assetId) !== asset || asset.name !== validation.normalizedName) {
          return {
            success: false,
            error: '保存素材名称失败，素材已变化，无法回滚',
            code: 'rollback_failed',
          }
        }

        asset.name = previousName
        const rolledBack = await assetPersistenceService.saveMeta(asset).catch(() => false)
        return rolledBack
          ? { success: false, error: '保存素材名称失败，已恢复原名称', code: 'persistence_failed' }
          : {
              success: false,
              error: '保存素材名称失败，内存名称已恢复，但 Meta 回滚失败',
              code: 'rollback_failed',
            }
      },
      guard?.signal,
    )
  }

  async function removeAsset(assetId: string, guard?: CommitGuard): Promise<void> {
    guard?.signal?.throwIfAborted()
    const asset = getAsset(assetId)
    if (!asset) return

    const scope = assetPersistenceService.contextForAsset(asset)
    await withProjectLibraryLock(
      scope,
      (lockContext) => {
        scope.assertActive()
        if (getAsset(assetId) !== asset) throw new Error('删除目标已变化')
        return removeAssetInLock(asset.id, lockContext, guard)
      },
      guard?.signal,
    )
  }

  /**
   * 仅供已持有工程素材库锁的创建/导入失败清理使用。
   * 通过锁上下文令牌校验调用方确实处于当前锁任务内。
   */
  async function removeAssetInLock(
    assetId: string,
    lockContext: ProjectLibraryLockContext,
    guard?: CommitGuard,
  ): Promise<void> {
    if (!isHoldingProjectLibraryLock(lockContext)) {
      throw new Error('删除素材需要持有工程素材库锁')
    }

    const asset = getAsset(assetId)
    if (!asset) return

    guard?.signal?.throwIfAborted()
    guard?.beforeCommit?.()
    const context = assetPersistenceService.contextForAsset(asset)
    context.assertActive()
    notifyLifecycle('onAssetRemoving', asset)
    try {
      const deleteResult = await assetPersistenceService.deleteAssetFiles(asset, {
        ...guard,
        linkedLockHeld: true,
      })
      if (!deleteResult.success) {
        throw new Error(deleteResult.error || `删除素材失败: ${asset.name}`)
      }
    } catch (error) {
      if (getAsset(assetId) === asset) notifyLifecycle('onAssetRemoveFailed', asset)
      throw error
    }

    context.assertActive()
    if (getAsset(assetId) !== asset) return
    const handler = familyHandlers.get(asset.family)
    if (handler?.cleanupRuntime) {
      await handler.cleanupRuntime(asset).catch((error) => {
        console.warn(`[AssetModule] 清理素材运行时资源失败: ${asset.id}`, error)
      })
    }
    context.assertActive()
    if (getAsset(assetId) !== asset) return
    // 正文不缓存，删除后只需丢弃展示状态，不依赖 Family 是否注册 cleanupRuntime。
    assetRuntimeStore.reset(asset.id)

    const index = assets.value.findIndex((item) => item.id === asset.id)
    if (index >= 0) assets.value.splice(index, 1)
    notifyLifecycle('onAssetRemoved', asset)

    console.log('[AssetModule] 已删除资产', {
      id: asset.id,
      name: asset.name,
      family: asset.family,
    })
  }

  const persistenceLibrary: AssetPersistenceLibrary = {
    getAsset,
    getDirectory: () => undefined,
    getSiblingItemNames: () => [],
    validateLibraryItemName: (name) => ({
      ok: true,
      normalizedName: normalizeLibraryName(name),
    }),
    addAsset,
    removeAssetInLock,
  }
  assetPersistenceService.configureLibrary(persistenceLibrary)

  return {
    assets,
    addAsset,
    getAsset,
    getAllAssets,
    getAssetsByFamily,
    removeAsset,
    removeAssetInLock,
    updateAssetName,
    renameAsset,
    setAssetNameValidator,
    registerFamilyHandler,
    registerAssetLifecycleListener,
    configurePersistenceLibrary(library: AssetPersistenceLibrary): void {
      Object.assign(persistenceLibrary, library)
      assetPersistenceService.configureLibrary(persistenceLibrary)
    },
  }
}

export type AssetModule = ReturnType<typeof createAssetModule>

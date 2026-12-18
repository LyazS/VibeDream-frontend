import { ref, watch, computed } from 'vue'
import { debounce, throttle } from 'lodash'
import type { ModuleRegistry } from './ModuleRegistry'
import { MODULE_NAMES } from './ModuleRegistry'
import type { UnifiedProjectModule } from './UnifiedProjectModule'
import type { UnifiedTimelineModule } from './UnifiedTimelineModule'
import type { UnifiedTrackModule } from './UnifiedTrackModule'
import type { AssetModule } from './AssetModule'
import type { UnifiedConfigModule } from './UnifiedConfigModule'
import type { UnifiedDirectoryModule } from './UnifiedDirectoryModule'
import { assetPersistenceService } from '@/core/asset/persistence'
import type { UnifiedLibraryAssetData } from '@/core/asset/types'
import { isMediaAsset } from '@/core/asset/types'

/**
 * 自动保存配置
 */
interface AutoSaveConfig {
  debounceTime: number // 防抖时间（毫秒）
  throttleTime: number // 节流时间（毫秒）
  maxRetries: number // 最大重试次数
  enabled: boolean // 是否启用自动保存
}

/**
 * 自动保存状态
 */
interface AutoSaveState {
  isEnabled: boolean
  lastSaveTime: Date | null
  saveCount: number
  errorCount: number
  // 🔥 标记累积字段
  configChanged: boolean
  contentChanged: boolean
  directoryChanged: boolean
}

/**
 * 统一自动保存模块
 * 提供防抖+节流的自动保存策略，适配新架构的模块化设计
 */
export function createUnifiedAutoSaveModule(
  registry: ModuleRegistry,
  config: Partial<AutoSaveConfig> = {},
) {
  // 通过注册中心获取依赖模块
  const projectModule = registry.get<UnifiedProjectModule>(MODULE_NAMES.PROJECT)
  const timelineModule = registry.get<UnifiedTimelineModule>(MODULE_NAMES.TIMELINE)
  const trackModule = registry.get<UnifiedTrackModule>(MODULE_NAMES.TRACK)
  const assetModule = registry.get<AssetModule>(MODULE_NAMES.ASSET)
  const configModule = registry.get<UnifiedConfigModule>(MODULE_NAMES.CONFIG)
  const directoryModule = registry.get<UnifiedDirectoryModule>(MODULE_NAMES.DIRECTORY)

  // 数据监听器配置
  const dataWatchers = {
    timelineItems: timelineModule.timelineItems,
    customEffectItems: timelineModule.customEffectItems,
    tracks: trackModule.tracks,
    projectConfig: computed(() => ({
      videoResolution: configModule.videoResolution.value,
      timelineDurationFrames: configModule.timelineDurationFrames.value,
    })),
    // 🆕 添加目录配置监听
    directoryConfig: computed(() => ({
      directories: directoryModule.directories.value,
      openTabs: directoryModule.openTabs.value,
      activeTabId: directoryModule.activeTabId.value,
      viewMode: directoryModule.viewMode.value,
      sortBy: directoryModule.sortBy.value,
      sortOrder: directoryModule.sortOrder.value,
    })),
  }

  // ==================== 配置管理 ====================

  // 默认配置
  const defaultConfig: AutoSaveConfig = {
    debounceTime: 2000, // 2秒防抖
    throttleTime: 30000, // 30秒强制保存
    maxRetries: 3,
    enabled: true,
  }

  const finalConfig = { ...defaultConfig, ...config }

  // ==================== 状态管理 ====================

  // 自动保存状态
  const autoSaveState = ref<AutoSaveState>({
    isEnabled: finalConfig.enabled,
    lastSaveTime: null,
    saveCount: 0,
    errorCount: 0,
    // 🔥 初始化标记累积字段
    configChanged: false,
    contentChanged: false,
    directoryChanged: false,
  })

  // lodash 节流防抖函数引用
  let debouncedSave: ReturnType<typeof debounce> | null = null
  let throttledSave: ReturnType<typeof throttle> | null = null
  let retryCount = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  // 监听器清理函数数组
  const unwatchFunctions: (() => void)[] = []

  // ==================== 资产 Watch 管理 ====================

  /** key: assetId, value: unwatch 函数 */
  const assetWatchers = new Map<string, () => void>()

  /** key: assetId, value: 防抖保存函数 */
  const assetSaveDebouncers = new Map<string, ReturnType<typeof debounce>>()

  /**
   * 为单个资产设置 watch
   * @param asset 素材库资产（媒体或文本）
   */
  function setupAssetWatcher(asset: UnifiedLibraryAssetData): void {
    const existingUnwatch = assetWatchers.get(asset.id)
    if (existingUnwatch) {
      existingUnwatch()
    }

    const debouncedSave = debounce(async () => {
      try {
        if (!assetModule.getAsset(asset.id)) {
          // 防抖窗口内资产已被删除：这次保存已无意义，直接丢弃。
          return
        }
        const success = await assetPersistenceService.saveMeta(asset)
        if (success) {
          console.log(`✅ [AutoSave] metafile 保存成功: ${asset.name}`)
        } else {
          console.warn(`⚠️ [AutoSave] metafile 保存失败: ${asset.name}`)
        }
      } catch (error) {
        console.error(`❌ [AutoSave] metafile 保存失败: ${asset.name}`, error)
      }
    }, 1000)

    assetSaveDebouncers.set(asset.id, debouncedSave)

    const unwatch = watch(
      () => ({
        name: asset.name,
        parentDirectoryId: asset.parentDirectoryId,
        // Track commits already await their own .meta write.
        metadata: isMediaAsset(asset)
          ? JSON.stringify({
              indexing: asset.metadata?.indexing,
              musicAnalysis: asset.metadata?.musicAnalysis,
            })
          : undefined,
      }),
      (newValues, oldValues) => {
        const nameChanged = newValues.name !== oldValues.name
        const parentDirectoryChanged = newValues.parentDirectoryId !== oldValues.parentDirectoryId
        const metadataChanged = newValues.metadata !== oldValues.metadata
        if (nameChanged || parentDirectoryChanged || metadataChanged) {
          console.log(`📝 [AutoSave] 检测到资产变化: ${asset.id}`, {
            nameChanged,
            parentDirectoryChanged,
            metadataChanged,
            oldName: oldValues.name,
            newName: newValues.name,
          })
          debouncedSave()
        }
      },
      { deep: true },
    )

    assetWatchers.set(asset.id, unwatch)
  }

  /**
   * 清理单个资产的 watch
   */
  function cleanupAssetWatcher(assetId: string): void {
    const unwatch = assetWatchers.get(assetId)
    if (unwatch) {
      unwatch()
      assetWatchers.delete(assetId)
    }

    const debouncedSave = assetSaveDebouncers.get(assetId)
    if (debouncedSave) {
      debouncedSave.cancel()
      assetSaveDebouncers.delete(assetId)
    }
  }

  /**
   * 清理所有资产的 watch
   */
  function cleanupAllAssetWatchers(): void {
    assetWatchers.forEach((unwatch) => {
      unwatch()
    })
    assetWatchers.clear()

    assetSaveDebouncers.forEach((debouncedSave) => {
      debouncedSave.cancel()
    })
    assetSaveDebouncers.clear()
  }

  // ==================== 内部方法 ====================

  /**
   * 初始化节流防抖函数
   * 🔥 改进：不再接收 options 参数，使用累积的标记
   */
  function initializeDebounceThrottle() {
    // 清除现有的函数
    clearTimers()

    // 创建新的防抖函数（不再接收参数）
    debouncedSave = debounce(() => {
      performSave()
    }, finalConfig.debounceTime)

    // 创建新的节流函数（不再接收参数）
    throttledSave = throttle(
      () => {
        // 检查是否有任何待保存的变化
        if (
          autoSaveState.value.configChanged ||
          autoSaveState.value.contentChanged ||
          autoSaveState.value.directoryChanged
        ) {
          console.log('⏰ [AutoSave] 节流触发强制保存')
          performSave()
        }
      },
      finalConfig.throttleTime,
      { leading: false, trailing: true },
    )
  }

  /**
   * 清除所有定时器
   */
  function clearTimers() {
    clearTimeout(retryTimer)
    debouncedSave?.cancel()
    throttledSave?.cancel()
    debouncedSave = null
    throttledSave = null
  }

  // Consume only this snapshot. A clip may change while the previous
  // timeline.json is still saving, so newer changes must remain pending.
  async function performSave(): Promise<boolean> {
    const state = autoSaveState.value
    if (projectModule.isSaving.value) {
      if (state.isEnabled) debouncedSave?.()
      return false
    }
    const { configChanged, contentChanged, directoryChanged } = state
    if (!configChanged && !contentChanged && !directoryChanged) return true
    clearTimeout(retryTimer)
    state.configChanged = state.contentChanged = state.directoryChanged = false
    try {
      await projectModule.saveCurrentProject({ configChanged, contentChanged, directoryChanged })
      state.lastSaveTime = new Date()
      state.saveCount++
      retryCount = 0
      return true
    } catch (error) {
      console.error('❌ [AutoSave] 自动保存失败:', error)
      state.errorCount++
      state.configChanged ||= configChanged
      state.contentChanged ||= contentChanged
      state.directoryChanged ||= directoryChanged
      // Keep the failed flags for the next edit or manual retry even after the retry limit.
      if (state.isEnabled && retryCount < finalConfig.maxRetries) {
        retryCount++
        retryTimer = setTimeout(() => void performSave(), 5000 * retryCount)
      } else {
        retryCount = 0
      }
      return false
    }
  }

  /**
   * 触发自动保存（防抖+节流）
   * 🔥 改进：使用标记累积机制，确保所有变化类型都被记录
   * @param options 保存选项，用于区分保存配置还是内容
   */
  function triggerAutoSave(options?: {
    configChanged?: boolean
    contentChanged?: boolean
    directoryChanged?: boolean
  }) {
    if (!autoSaveState.value.isEnabled) {
      return
    }

    // 🔥 核心改进：累积变化标记（使用 OR 逻辑）
    if (options?.configChanged) {
      autoSaveState.value.configChanged = true
    }
    if (options?.contentChanged) {
      autoSaveState.value.contentChanged = true
    }
    if (options?.directoryChanged) {
      autoSaveState.value.directoryChanged = true
    }

    console.log('📝 [AutoSave] 累积变化标记:', {
      configChanged: autoSaveState.value.configChanged,
      contentChanged: autoSaveState.value.contentChanged,
      directoryChanged: autoSaveState.value.directoryChanged,
    })

    // 触发防抖和节流（不传递参数）
    debouncedSave?.()
    throttledSave?.()
  }

  // ==================== 公共方法 ====================

  /**
   * 启用自动保存
   */
  function enableAutoSave() {
    autoSaveState.value.isEnabled = true
    initializeDebounceThrottle() // 重新初始化节流防抖函数
    setupWatchers() // 重新设置监听器
    console.log('✅ [AutoSave] 自动保存已启用')
  }

  /**
   * 禁用自动保存
   */
  function disableAutoSave() {
    autoSaveState.value.isEnabled = false
    clearTimers()
    clearWatchers() // 清除监听器
    console.log('⏸️ [AutoSave] 自动保存已禁用')
  }

  /**
   * 手动触发保存
   * 🔥 改进：手动保存前设置所有标记为true
   */
  async function manualSave(): Promise<boolean> {
    debouncedSave?.cancel()
    throttledSave?.cancel()
    // 手动保存时，标记所有类型的变化
    autoSaveState.value.configChanged = true
    autoSaveState.value.contentChanged = true
    autoSaveState.value.directoryChanged = true
    return await performSave()
  }

  /**
   * 重置自动保存状态
   * 🔥 改进：重置标记累积字段
   */
  function resetAutoSaveState() {
    autoSaveState.value = {
      isEnabled: finalConfig.enabled,
      lastSaveTime: null,
      saveCount: 0,
      errorCount: 0,
      // 🔥 重置标记
      configChanged: false,
      contentChanged: false,
      directoryChanged: false,
    }
    retryCount = 0
    clearTimers()
  }

  /**
   * 销毁模块，清理所有资源
   */
  function destroy() {
    clearTimers()
    clearWatchers()

    cleanupAllAssetWatchers()

    console.log('🧹 [AutoSave] 模块已销毁')
  }

  // ==================== 数据监听设置 ====================

  /**
   * 设置数据监听器
   */
  function setupWatchers() {
    if (!finalConfig.enabled || !autoSaveState.value.isEnabled) {
      return
    }

    // 清除现有监听器
    clearWatchers()

    // 监听时间轴项目变化 - 内容变化
    // ✅ 使用精确字段监听，只监听需要持久化的字段
    const unwatchTimelineItems = watch(
      () =>
        dataWatchers.timelineItems.value?.map((item) => ({
          id: item.id,
          mediaItemId: item.mediaItemId,
          trackId: item.trackId,
          timelineStatus: item.timelineStatus,
          timelinePlaceholder: item.timelinePlaceholder,
          provenance: item.provenance,
          mediaType: item.mediaType,
          timeRange: item.timeRange,
          markers: item.markers,
          aiMarks: item.aiMarks,
          anchorSource: item.anchorSource,
          musicStructureOverlay: item.musicStructureOverlay,
          subjectMask: item.subjectMask,
          motionFollow: item.motionFollow,
          baseRenderConfig: item.baseRenderConfig, // ✅ 监听
          animation: item.animation, // ✅ 监听
          // ❌ 不监听 runtime（包括 runtime.renderConfig）
        })),
      () => {
        if (autoSaveState.value.isEnabled) {
          console.log('🔍 [AutoSave] timelineItems changed')
          triggerAutoSave({ contentChanged: true })
        }
      },
      { deep: true },
    )
    unwatchFunctions.push(unwatchTimelineItems)

    const unwatchCustomEffectItems = watch(
      () =>
        dataWatchers.customEffectItems.value?.map((item) => ({
          id: item.id,
          itemKind: item.itemKind,
          effectDirectoryId: item.effectDirectoryId,
          trackId: item.trackId,
          timeRange: item.timeRange,
          effectParams: item.effectParams,
        })),
      () => {
        if (autoSaveState.value.isEnabled) {
          triggerAutoSave({ contentChanged: true })
        }
      },
      { deep: true },
    )
    unwatchFunctions.push(unwatchCustomEffectItems)

    // 监听轨道变化 - 内容变化
    const unwatchTracks = watch(
      () => dataWatchers.tracks.value,
      () => {
        if (autoSaveState.value.isEnabled) {
          // console.log('🔄 [AutoSave] 检测到轨道变化')
          triggerAutoSave({ contentChanged: true })
        }
      },
      { deep: true },
    )
    unwatchFunctions.push(unwatchTracks)

    // 监听项目配置变化 - 配置变化
    const unwatchProjectConfig = watch(
      () => dataWatchers.projectConfig.value,
      () => {
        if (autoSaveState.value.isEnabled) {
          // console.log('🔄 [AutoSave] 检测到项目配置变化')
          triggerAutoSave({ configChanged: true })
        }
      },
      { deep: true },
    )
    unwatchFunctions.push(unwatchProjectConfig)

    // 🆕 监听目录配置变化 - 目录变化
    const unwatchDirectoryConfig = watch(
      () => dataWatchers.directoryConfig.value,
      () => {
        if (autoSaveState.value.isEnabled) {
          // console.log('🔄 [AutoSave] 检测到目录配置变化')
          triggerAutoSave({ directoryChanged: true })
        }
      },
      { deep: true },
    )
    unwatchFunctions.push(unwatchDirectoryConfig)
  }

  /**
   * 清除所有监听器
   */
  function clearWatchers() {
    unwatchFunctions.forEach((unwatch) => unwatch())
    unwatchFunctions.length = 0
  }

  // ==================== 初始化 ====================

  // 初始化节流防抖函数
  initializeDebounceThrottle()

  // 只有在启用状态下才设置监听器
  if (finalConfig.enabled && autoSaveState.value.isEnabled) {
    setupWatchers()
  }

  // ==================== 导出接口 ====================

  assetModule.registerAssetLifecycleListener({
    onAssetAdded: setupAssetWatcher,
    onAssetRemoving: (asset) => cleanupAssetWatcher(asset.id),
    onAssetRemoveFailed: setupAssetWatcher,
  })

  return {
    // 状态
    autoSaveState,

    // 配置
    config: finalConfig,

    // 方法
    enableAutoSave,
    disableAutoSave,
    manualSave,
    triggerAutoSave,
    resetAutoSaveState,
    destroy,
    cleanupAllAssetWatchers,
  }
}

// 导出类型定义
export type UnifiedAutoSaveModule = ReturnType<typeof createUnifiedAutoSaveModule>

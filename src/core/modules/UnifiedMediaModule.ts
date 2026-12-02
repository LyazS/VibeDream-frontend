import { disposeBunnyObjects } from '@/core/bunnyUtils/BunnyProcessor'
import { ref, watch } from 'vue'
import {
  type UnifiedMediaItemData,
  type UnifiedMediaItemMetadata,
  type MediaType,
  createUnifiedMediaItemData,
  MediaItemQueries,
  UnifiedMediaItemActions,
} from '@/core'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { ModuleRegistry } from '@/core/modules/ModuleRegistry'
import { MODULE_NAMES } from '@/core/modules/ModuleRegistry'
import type { UnifiedAutoSaveModule } from '@/core/modules/UnifiedAutoSaveModule'
import type { UnifiedTimelineModule } from '@/core/modules/UnifiedTimelineModule'
import { getDataSourceRegistry } from '@/core/datasource/registry'
import type { PreparedMediaFile } from '@/core/datasource/core/BaseDataSourceProcessor'
import { globalMetaFileManager } from '@/core/managers/media/globalMetaFileManager'
import type { MediaLibraryAssetData, UnifiedLibraryAssetData } from '@/core/asset/types'
import { getLibraryNameKey, normalizeLibraryName } from '@/core/directory/libraryName'

// ==================== 统一媒体项目调试工具 ====================

/**
 * 统一媒体项目调试信息打印函数
 * @param operation 操作名称
 * @param details 操作详情
 * @param mediaItems 统一媒体项目数组
 */
function printUnifiedDebugInfo(
  operation: string,
  details: unknown,
  mediaItems: UnifiedMediaItemData[],
) {
  const timestamp = new Date().toLocaleTimeString()
  console.group(`🎬 [${timestamp}] ${operation}`)

  if (details) {
    console.log('📋 操作详情:', details)
  }

  console.log('📚 统一媒体项目状态:')
  console.table(
    mediaItems.map((item) => ({
      id: item.id,
      name: item.name,
      duration: item.duration ? `${item.duration}帧` : '未知',
      mediaType: item.mediaType,
      mediaStatus: item.mediaStatus,
      sourceType: item.source.type,
      sourceProgress: `${item.source.progress}%`,
      createdAt: new Date(item.createdAt).toLocaleTimeString(),
    })),
  )

  console.log('📊 统计信息:')
  const statusCounts = mediaItems.reduce(
    (acc, item) => {
      acc[item.mediaStatus] = (acc[item.mediaStatus] || 0) + 1
      return acc
    },
    {} as Record<string, number>,
  )

  console.log(`- 总项目数: ${mediaItems.length}`)
  console.log(`- 状态分布:`, statusCounts)

  console.groupEnd()
}

// ==================== 统一媒体项目管理模块 ====================

/**
 * 统一媒体管理模块
 * 负责管理素材库中的统一媒体项目
 */
export function createUnifiedMediaModule(registry: ModuleRegistry) {
  type AssetNameValidationResult =
    | { ok: true; normalizedName: string }
    | { ok: false; error: string; code: string }
  let assetNameValidator:
    | ((assetId: string, newName: string) => AssetNameValidationResult)
    | null = null

  function setAssetNameValidator(
    validator: (assetId: string, newName: string) => AssetNameValidationResult,
  ): void {
    assetNameValidator = validator
  }

  function validateMediaName(assetId: string, newName: string): AssetNameValidationResult {
    const asset = getMediaAsset(assetId)
    if (!asset) return { ok: false, error: '素材不存在', code: 'item_not_found' }

    const normalizedName = normalizeLibraryName(newName)
    if (!normalizedName) {
      return { ok: false, error: '素材名称不能为空', code: 'invalid_name' }
    }

    const duplicate = mediaItems.value.find(
      (item) =>
        item.id !== assetId &&
        item.parentDirectoryId === asset.parentDirectoryId &&
        getLibraryNameKey(item.name) === getLibraryNameKey(normalizedName),
    )
    if (duplicate) {
      return { ok: false, error: `当前目录下已存在同名项目“${normalizedName}”`, code: 'duplicate_name' }
    }

    return { ok: true, normalizedName }
  }

  // ==================== 状态定义 ====================

  // 统一媒体项目列表
  const mediaItems = ref<UnifiedMediaItemData[]>([])
  const preparedMediaFiles = new Map<string, PreparedMediaFile>()

  // ==================== 媒体项目管理方法 ====================

  /**
   * 添加媒体项目到素材库
   * @param mediaItem 媒体项目
   */
  function addMediaItem(mediaItem: UnifiedMediaItemData) {
    globalMetaFileManager.bindAsset(mediaItem)
    mediaItems.value.push(mediaItem)
    const autoSaveModule = registry.get<UnifiedAutoSaveModule>(MODULE_NAMES.AUTOSAVE)
    autoSaveModule.setupMediaItemWatcher(mediaItem)
    printUnifiedDebugInfo(
      '添加统一媒体项目到素材库',
      {
        mediaItemId: mediaItem.id,
        name: mediaItem.name,
        duration: mediaItem.duration,
        mediaType: mediaItem.mediaType,
        mediaStatus: mediaItem.mediaStatus,
        sourceType: mediaItem.source.type,
      },
      getAllMediaItems(),
    )
  }

  function addAsset(asset: UnifiedLibraryAssetData) {
    addMediaItem(asset)
  }

  /**
   * 从素材库删除媒体项目
   * @param mediaItemId 媒体项目ID
   */
  async function removeMediaItem(mediaItemId: string) {
    const index = mediaItems.value.findIndex(
      (item: UnifiedMediaItemData) => item.id === mediaItemId,
    )
    if (index > -1) {
      const mediaItem = mediaItems.value[index]

      const autoSaveModule = registry.get<UnifiedAutoSaveModule>(MODULE_NAMES.AUTOSAVE)
      autoSaveModule.cleanupMediaItemWatcher(mediaItemId)
      try {
        const deleteResult = await globalMetaFileManager.deleteAssetFiles(mediaItem)
        if (!deleteResult.success)
          throw new Error(deleteResult.error || `删除素材失败: ${mediaItem.name}`)
      } catch (error) {
        autoSaveModule.setupMediaItemWatcher(mediaItem)
        throw error
      }

      // 3. 清理相关的时间轴项目
      await cleanupRelatedTimelineItems(mediaItemId)

      preparedMediaFiles.delete(mediaItemId)
      await disposeBunnyObjects(mediaItem.runtime.bunny).catch((error) => {
        console.warn('释放素材解码资源失败', error)
      })
      delete mediaItem.runtime.bunny
      if (mediaItem.source.type === 'linked-file') delete mediaItem.source.checkedFile

      // 6. 从数组中移除
      const currentIndex = mediaItems.value.indexOf(mediaItem)
      if (currentIndex >= 0) mediaItems.value.splice(currentIndex, 1)

      printUnifiedDebugInfo(
        '从素材库删除统一媒体项目',
        {
          mediaItemId,
          mediaItemName: mediaItem.name,
        },
        getAllMediaItems(),
      )
    }
  }

  async function removeAsset(assetId: string) {
    if (getMediaItem(assetId)) {
      await removeMediaItem(assetId)
    }
  }

  /**
   * 根据ID获取媒体项目
   * @param mediaItemId 媒体项目ID（可以为null，此时返回undefined）
   * @returns 媒体项目或undefined
   */
  function getMediaItem(mediaItemId: string | null): UnifiedMediaItemData | undefined {
    if (mediaItemId === null) {
      return undefined
    }
    return mediaItems.value.find((item: UnifiedMediaItemData) => item.id === mediaItemId)
  }

  function getMediaAsset(assetId: string | null): MediaLibraryAssetData | undefined {
    return getMediaItem(assetId) as MediaLibraryAssetData | undefined
  }

  function getAsset(assetId: string | null): UnifiedLibraryAssetData | undefined {
    if (assetId === null) {
      return undefined
    }

    return getMediaItem(assetId) as UnifiedLibraryAssetData | undefined
  }

  function getAllAssets(): UnifiedLibraryAssetData[] {
    return [...mediaItems.value]
  }

  /**
   * 获取所有媒体项目
   * @returns 所有媒体项目的数组
   */
  function getAllMediaItems(): UnifiedMediaItemData[] {
    return [...mediaItems.value]
  }

  /**
   * 更新媒体项目名称
   * @param mediaItemId 媒体项目ID
   * @param newName 新名称
   */
  function updateMediaItemName(mediaItemId: string, newName: string) {
    const validation = assetNameValidator
      ? assetNameValidator(mediaItemId, newName)
      : validateMediaName(mediaItemId, newName)
    if (!validation.ok) return validation

    const mediaItem = getMediaItem(mediaItemId)
    if (!mediaItem) return { ok: false, error: '素材不存在', code: 'item_not_found' }
    UnifiedMediaItemActions.updateName(mediaItem, validation.normalizedName)
    void globalMetaFileManager.saveMetaFile(mediaItem)
    return { ok: true }
  }

  function updateAssetName(assetId: string, newName: string) {
    const validation = assetNameValidator
      ? assetNameValidator(assetId, newName)
      : validateMediaName(assetId, newName)
    if (!validation.ok) return validation

    const asset = getAsset(assetId)
    if (!asset) return { ok: false, error: '素材不存在', code: 'item_not_found' }
    asset.name = validation.normalizedName
    void globalMetaFileManager.saveMetaFile(asset)
    return { ok: true }
  }

  /**
   * 修改素材名称并等待 Meta 写入完成，供可撤销命令使用。
   */
  async function renameAsset(
    assetId: string,
    newName: string,
  ): Promise<{ success: boolean; error?: string; code?: string }> {
    const asset = getAsset(assetId)
    if (!asset) {
      return { success: false, error: '素材不存在', code: 'item_not_found' }
    }

    const validation = assetNameValidator
      ? assetNameValidator(assetId, newName)
      : validateMediaName(assetId, newName)
    if (!validation.ok) {
      return { success: false, error: validation.error, code: validation.code }
    }

    const normalizedName = validation.normalizedName

    const previousName = asset.name
    asset.name = normalizedName
    const persisted = await globalMetaFileManager.saveMetaFile(asset).catch(() => false)
    if (persisted) {
      return { success: true }
    }

    if (getAsset(assetId) !== asset || asset.name !== normalizedName) {
      return {
        success: false,
        error: '保存素材名称失败，素材已变化，无法回滚',
        code: 'rollback_failed',
      }
    }

    asset.name = previousName
    const rolledBack = await globalMetaFileManager.saveMetaFile(asset).catch(() => false)
    return rolledBack
      ? { success: false, error: '保存素材名称失败，已恢复原名称', code: 'persistence_failed' }
      : {
          success: false,
          error: '保存素材名称失败，内存名称已恢复，但 Meta 回滚失败',
          code: 'rollback_failed',
        }
  }

  /**
   * 更新媒体项目
   * @param updatedMediaItem 更新后的媒体项目
   */
  function updateMediaItem(updatedMediaItem: UnifiedMediaItemData) {
    const index = mediaItems.value.findIndex(
      (item: UnifiedMediaItemData) => item.id === updatedMediaItem.id,
    )
    if (index !== -1) {
      mediaItems.value[index] = updatedMediaItem
      console.log(`统一媒体项目已更新: ${updatedMediaItem.id} -> ${updatedMediaItem.name}`)
    }
  }

  /**
   * 更新媒体项的元数据
   * @param mediaId 媒体项目ID
   * @param metadata 元数据（部分更新）
   */
  function updateMediaItemMetadata(mediaId: string, metadata: Partial<UnifiedMediaItemMetadata>) {
    const mediaItem = getMediaItem(mediaId)
    if (!mediaItem) return

    // 初始化 metadata 对象（如果不存在）
    if (!mediaItem.metadata) {
      mediaItem.metadata = {}
    }

    // 合并元数据
    mediaItem.metadata = {
      ...mediaItem.metadata,
      ...metadata,
    }

    console.log(`✅ [UnifiedMediaModule] 媒体项元数据已更新: ${mediaItem.name}`)
  }

  // ==================== 分辨率管理方法 ====================

  /**
   * 获取视频原始分辨率
   * @param mediaItemId 素材ID（可以为null，此时返回默认分辨率）
   * @returns 视频分辨率对象
   */
  function getVideoOriginalResolution(mediaItemId: string | null): {
    width: number
    height: number
  } {
    const mediaItem = getMediaItem(mediaItemId)
    if (mediaItem && mediaItem.mediaType === 'video' && mediaItem.runtime.bunny) {
      const size = MediaItemQueries.getOriginalSize(mediaItem)
      if (size) {
        return size
      }
    }
    // 默认分辨率
    return { width: -1, height: -1 }
  }

  /**
   * 获取图片原始分辨率
   * @param mediaItemId 素材ID（可以为null，此时返回默认分辨率）
   * @returns 图片分辨率对象
   */
  function getImageOriginalResolution(mediaItemId: string | null): {
    width: number
    height: number
  } {
    const mediaItem = getMediaItem(mediaItemId)
    if (mediaItem && mediaItem.mediaType === 'image' && mediaItem.runtime.bunny) {
      const size = MediaItemQueries.getOriginalSize(mediaItem)
      if (size) {
        return size
      }
    }
    // 默认分辨率
    return { width: -1, height: -1 }
  }

  // ==================== 异步等待方法 ====================

  /**
   * 等待媒体项目解析完成
   * 使用Vue的watch机制监听status状态变化，更符合响应式编程模式
   * @param mediaItemId 媒体项目ID
   * @returns Promise<boolean> 解析成功返回true，解析失败抛出错误
   */
  function waitForMediaItemReady(mediaItemId: string): Promise<boolean> {
    const mediaItem = getMediaItem(mediaItemId)

    if (!mediaItem) {
      return Promise.reject(new Error(`找不到媒体项目: ${mediaItemId}`))
    }

    // 使用 Vue watch 监听状态变化，immediate: true 会立即检查当前状态
    return new Promise((resolve, reject) => {
      let unwatch: (() => void) | null = null

      unwatch = watch(
        () => mediaItem.mediaStatus,
        (newStatus) => {
          if (newStatus === 'ready') {
            unwatch?.()
            resolve(true)
          } else if (
            newStatus === 'error' ||
            newStatus === 'cancelled' ||
            newStatus === 'missing'
          ) {
            unwatch?.()
            reject(new Error(`媒体项目解析失败: ${mediaItem.name}, 状态: ${newStatus}`))
          }
          // 如果是其他状态，继续等待
        },
        { immediate: true }, // 立即执行一次，检查当前状态
      )
    })
  }

  // ==================== 数据源状态同步方法 ====================
  // 注意：handleSourceStatusChange方法已移除，现在由各个管理器直接处理媒体状态

  /**
   * Resource DAG 使用的 datasource 直接执行入口。
   *
   * 调度由 JobRuntime / DagScheduler 负责，这里只负责把请求分发到具体 datasource 执行器。
   */
  async function processMediaSourceDirectly(mediaItem: UnifiedMediaItemData): Promise<void> {
    console.log(`🚀 [UnifiedMediaModule] DAG处理媒体项目: ${mediaItem.name}`)

    const autoSaveModule = registry.get<UnifiedAutoSaveModule>(MODULE_NAMES.AUTOSAVE)
    autoSaveModule.setupMediaItemWatcher(mediaItem)

    const dsRegistry = getDataSourceRegistry()
    const processor = dsRegistry.getProcessor(mediaItem.source.type)

    if (!processor) {
      const error = new Error(`找不到对应的数据源处理器: ${mediaItem.source.type}`)
      console.error(`❌ [UnifiedMediaModule] ${error.message}`)
      UnifiedMediaItemActions.transitionTo(mediaItem, 'error')
      throw error
    }

    await processor.processTaskDirectly(mediaItem)
  }

  async function prepareMediaFileDirectly(mediaItem: UnifiedMediaItemData): Promise<void> {
    console.log(`📁 [UnifiedMediaModule] DAG准备媒体文件: ${mediaItem.name}`)

    const dsRegistry = getDataSourceRegistry()
    const processor = dsRegistry.getProcessor(mediaItem.source.type)

    if (!processor) {
      const error = new Error(`找不到对应的数据源处理器: ${mediaItem.source.type}`)
      console.error(`❌ [UnifiedMediaModule] ${error.message}`)
      UnifiedMediaItemActions.transitionTo(mediaItem, 'error')
      throw error
    }

    const source = mediaItem.source
    const preparedFile = await processor.prepareMediaFileForDag(mediaItem)
    globalMetaFileManager.assertAssetActive(mediaItem)
    if (source !== mediaItem.source) throw new Error('素材来源已变化')
    preparedMediaFiles.set(mediaItem.id, preparedFile)
  }

  function forgetPreparedMediaFile(mediaId: string) {
    preparedMediaFiles.delete(mediaId)
  }

  function hasPreparedMediaFile(mediaId: string): boolean {
    return preparedMediaFiles.has(mediaId)
  }

  async function decodePreparedMediaFileDirectly(mediaItem: UnifiedMediaItemData): Promise<void> {
    console.log(`🎞️ [UnifiedMediaModule] DAG解码媒体文件: ${mediaItem.name}`)

    const dsRegistry = getDataSourceRegistry()
    const processor = dsRegistry.getProcessor(mediaItem.source.type)

    if (!processor) {
      const error = new Error(`找不到对应的数据源处理器: ${mediaItem.source.type}`)
      console.error(`❌ [UnifiedMediaModule] ${error.message}`)
      UnifiedMediaItemActions.transitionTo(mediaItem, 'error')
      throw error
    }

    const preparedFile =
      preparedMediaFiles.get(mediaItem.id) ?? (await processor.prepareMediaFileForDag(mediaItem))

    try {
      await processor.decodePreparedMediaFileForDag(mediaItem, preparedFile)
    } finally {
      preparedMediaFiles.delete(mediaItem.id)
    }
  }

  // ==================== 便捷查询方法 ====================

  /**
   * 获取就绪的媒体项目
   */
  function getReadyMediaItems(): UnifiedMediaItemData[] {
    return mediaItems.value.filter(MediaItemQueries.isReady)
  }

  /**
   * 获取正在处理的媒体项目
   */
  function getProcessingMediaItems(): UnifiedMediaItemData[] {
    return mediaItems.value.filter(MediaItemQueries.isProcessing)
  }

  /**
   * 获取有错误的媒体项目
   */
  function getErrorMediaItems(): UnifiedMediaItemData[] {
    return mediaItems.value.filter(MediaItemQueries.hasAnyError)
  }

  /**
   * 根据媒体类型筛选项目
   */
  function getMediaItemsByType(mediaType: MediaType | 'unknown'): UnifiedMediaItemData[] {
    return mediaItems.value.filter((item) => item.mediaType === mediaType)
  }

  /**
   * 根据数据源类型筛选项目
   */
  function getMediaItemsBySourceType(sourceType: string): UnifiedMediaItemData[] {
    return mediaItems.value.filter((item) => item.source.type === sourceType)
  }

  /**
   * 获取媒体项目统计信息
   */
  function getMediaItemsStats() {
    const total = mediaItems.value.length
    const ready = getReadyMediaItems().length
    const processing = getProcessingMediaItems().length
    const error = getErrorMediaItems().length
    const pending = mediaItems.value.filter(MediaItemQueries.isPending).length

    return {
      total,
      ready,
      processing,
      error,
      pending,
      readyPercentage: total > 0 ? Math.round((ready / total) * 100) : 0,
    }
  }

  // ==================== 清理方法 ====================

  /**
   * 清理与媒体项目相关的时间轴项目
   * @param mediaItemId 媒体项目ID
   */
  async function cleanupRelatedTimelineItems(mediaItemId: string): Promise<void> {
    try {
      // 通过 registry 获取时间轴模块
      const timelineModule = registry.get<UnifiedTimelineModule>(MODULE_NAMES.TIMELINE)

      if (!timelineModule) {
        console.warn('⚠️ 时间轴模块未初始化，跳过时间轴项目清理')
        return
      }

      // 获取所有时间轴项目
      const timelineItems = timelineModule.timelineItems.value

      // 找出使用该素材的所有时间轴项目
      const relatedTimelineItems = timelineItems.filter(
        (item: UnifiedTimelineItemData) => item.mediaItemId === mediaItemId,
      )

      // 清理每个相关的时间轴项目
      for (const timelineItem of relatedTimelineItems) {
        console.log(`🧹 清理时间轴项目: ${timelineItem.id}`)
        await timelineModule.removeTimelineItem(timelineItem.id)
      }

      console.log(`✅ 已清理 ${relatedTimelineItems.length} 个相关时间轴项目`)
    } catch (error) {
      console.error(`❌ 清理相关时间轴项目失败: ${mediaItemId}`, error)
    }
  }


  return {
    // 状态
    mediaItems,

    // 媒体项目管理方法
    addMediaItem,
    removeMediaItem,
    getMediaItem,
    getMediaAsset,
    setAssetNameValidator,
    updateMediaItemName,
    updateMediaItem,
    updateMediaItemMetadata,
    getAllMediaItems,
    addAsset,
    removeAsset,
    getAsset,
    getAllAssets,
    updateAssetName,
    renameAsset,

    // 分辨率管理方法
    getVideoOriginalResolution,
    getImageOriginalResolution,

    // 异步等待方法
    waitForMediaItemReady,

    // 数据源处理方法
    processMediaSourceDirectly,
    prepareMediaFileDirectly,
    hasPreparedMediaFile,
    forgetPreparedMediaFile,
    decodePreparedMediaFileDirectly,

    // 便捷查询方法
    getReadyMediaItems,
    getProcessingMediaItems,
    getErrorMediaItems,
    getMediaItemsByType,
    getMediaItemsBySourceType,
    getMediaItemsStats,

    // 清理方法
    cleanupRelatedTimelineItems,

    // 工厂函数和查询函数
    createUnifiedMediaItemData,
    MediaItemQueries,
    UnifiedMediaItemActions,
  }
}

// 导出类型定义
export type UnifiedMediaModule = ReturnType<typeof createUnifiedMediaModule>

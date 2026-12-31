import { computed, watch } from 'vue'
import { takeInspectedBitmap } from '@/core/asset/files/probe'
import { disposeBunnyObjects } from '@/core/bunnyUtils/BunnyProcessor'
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
import type { UnifiedTimelineModule } from '@/core/modules/UnifiedTimelineModule'
import { getDataSourceRegistry } from '@/core/datasource/registry'
import type { PreparedMediaFile } from '@/core/datasource/core/BaseDataSourceProcessor'
import { assetPersistenceService } from '@/core/asset/persistence'
import { isMediaAsset, type MediaLibraryAssetData } from '@/core/asset/types'
import type { AssetModule } from './AssetModule'

/**
 * 媒体资产模块
 * 只负责媒体资产的创建、处理、查询和运行时能力；统一资产集合由 AssetModule 维护。
 */
export function createUnifiedMediaModule(registry: ModuleRegistry) {
  const assetModule = registry.get<AssetModule>(MODULE_NAMES.ASSET)

  // 媒体查询缓存；权威集合始终是 AssetModule.assets。
  const mediaItems = computed<MediaLibraryAssetData[]>(() =>
    assetModule.getAssetsByFamily('media').filter(isMediaAsset),
  )
  const preparedMediaFiles = new Map<string, PreparedMediaFile>()

  /**
   * 根据 ID 获取媒体资产。
   */
  function getMediaItem(mediaItemId: string | null): UnifiedMediaItemData | undefined {
    const asset = assetModule.getAsset(mediaItemId)
    return isMediaAsset(asset) ? asset : undefined
  }

  /**
   * 更新媒体项的元数据
   * @param mediaId 媒体项目ID
   * @param metadata 元数据（部分更新）
   */
  function updateMediaItemMetadata(mediaId: string, metadata: Partial<UnifiedMediaItemMetadata>) {
    const mediaItem = getMediaItem(mediaId)
    if (!mediaItem) return

    if (!mediaItem.metadata) {
      mediaItem.metadata = {}
    }

    mediaItem.metadata = {
      ...mediaItem.metadata,
      ...metadata,
    }

    console.log(`✅ [UnifiedMediaModule] 媒体项元数据已更新: ${mediaItem.name}`)
  }

  // ==================== 分辨率管理方法 ====================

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
    return { width: -1, height: -1 }
  }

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
    return { width: -1, height: -1 }
  }

  // ==================== 异步等待方法 ====================

  async function waitForMediaItemReady(
    mediaItemId: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    signal?.throwIfAborted()
    const mediaItem = getMediaItem(mediaItemId)
    if (!mediaItem) throw new Error(`找不到媒体项目: ${mediaItemId}`)
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        unwatch()
        signal?.removeEventListener('abort', abort)
      }
      const abort = () => {
        cleanup()
        reject(signal?.reason)
      }
      const inspect = () => {
        const status = mediaItem.mediaStatus
        if (getMediaItem(mediaItemId) !== mediaItem) {
          cleanup()
          reject(new Error('媒体项目已移除'))
        } else if (status === 'ready') {
          cleanup()
          resolve(true)
        } else if (status === 'error' || status === 'cancelled' || status === 'missing') {
          cleanup()
          reject(new Error(`媒体项目解析失败: ${mediaItem.name}, 状态: ${status}`))
        }
      }
      const unwatch = watch([() => getMediaItem(mediaItemId), () => mediaItem.mediaStatus], inspect)
      signal?.addEventListener('abort', abort, { once: true })
      inspect()
    })
  }

  // ==================== 数据源直接处理入口 ====================

  function processorFor(mediaItem: UnifiedMediaItemData) {
    const processor = getDataSourceRegistry().getProcessor(mediaItem.source.type)
    if (processor) return processor
    UnifiedMediaItemActions.transitionTo(mediaItem, 'error')
    throw new Error(`找不到对应的数据源处理器: ${mediaItem.source.type}`)
  }

  function checkPreparedMedia(mediaItem: UnifiedMediaItemData, signal?: AbortSignal) {
    signal?.throwIfAborted()
    assetPersistenceService.assertAssetActive(mediaItem)
    if (getMediaItem(mediaItem.id) !== mediaItem) throw new Error('媒体项目已移除')
  }

  async function processMediaSourceDirectly(
    mediaItem: UnifiedMediaItemData,
    signal?: AbortSignal,
  ): Promise<void> {
    console.log(`🚀 [UnifiedMediaModule] DAG处理媒体项目: ${mediaItem.name}`)

    await processorFor(mediaItem).processTaskDirectly(mediaItem, signal)
  }

  async function prepareMediaFileDirectly(
    mediaItem: UnifiedMediaItemData,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted()
    console.log(`📁 [UnifiedMediaModule] DAG准备媒体文件: ${mediaItem.name}`)

    const preparedFile = await processorFor(mediaItem).prepareMediaFileForDag(mediaItem, signal)
    try {
      checkPreparedMedia(mediaItem, signal)
      preparedMediaFiles.set(mediaItem.id, preparedFile)
    } catch (error) {
      takeInspectedBitmap(preparedFile.file)?.close()
      throw error
    }
  }

  function forgetPreparedMediaFile(mediaId: string) {
    const prepared = preparedMediaFiles.get(mediaId)
    preparedMediaFiles.delete(mediaId)
    if (prepared) takeInspectedBitmap(prepared.file)?.close()
  }

  function hasPreparedMediaFile(mediaId: string): boolean {
    return preparedMediaFiles.has(mediaId)
  }

  async function decodePreparedMediaFileDirectly(
    mediaItem: UnifiedMediaItemData,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted()
    console.log(`🎞️ [UnifiedMediaModule] DAG解码媒体文件: ${mediaItem.name}`)

    const processor = processorFor(mediaItem)

    // 同步取走本次准备的文件，旧解码任务的 finally 不得清掉新任务的文件。
    const cached = preparedMediaFiles.get(mediaItem.id)
    preparedMediaFiles.delete(mediaItem.id)
    const prepared = cached ?? (await processor.prepareMediaFileForDag(mediaItem, signal))
    try {
      checkPreparedMedia(mediaItem, signal)
      await processor.decodePreparedMediaFileForDag(mediaItem, prepared, signal)
    } finally {
      takeInspectedBitmap(prepared.file)?.close()
    }
  }

  // ==================== 便捷查询方法 ====================

  function getReadyMediaItems(): UnifiedMediaItemData[] {
    return mediaItems.value.filter(MediaItemQueries.isReady)
  }

  function getProcessingMediaItems(): UnifiedMediaItemData[] {
    return mediaItems.value.filter(MediaItemQueries.isProcessing)
  }

  function getErrorMediaItems(): UnifiedMediaItemData[] {
    return mediaItems.value.filter(MediaItemQueries.hasAnyError)
  }

  function getMediaItemsByType(mediaType: MediaType | 'unknown'): UnifiedMediaItemData[] {
    return mediaItems.value.filter((item) => item.mediaType === mediaType)
  }

  function getMediaItemsBySourceType(sourceType: string): UnifiedMediaItemData[] {
    return mediaItems.value.filter((item) => item.source.type === sourceType)
  }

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

  async function cleanupRelatedTimelineItems(mediaItemId: string): Promise<void> {
    try {
      const timelineModule = registry.get<UnifiedTimelineModule>(MODULE_NAMES.TIMELINE)

      if (!timelineModule) {
        console.warn('⚠️ 时间轴模块未初始化，跳过时间轴项目清理')
        return
      }

      const timelineItems = timelineModule.timelineItems.value

      const relatedTimelineItems = timelineItems.filter(
        (item: UnifiedTimelineItemData) => item.mediaItemId === mediaItemId,
      )

      for (const timelineItem of relatedTimelineItems) {
        console.log(`🧹 清理时间轴项目: ${timelineItem.id}`)
        await timelineModule.removeTimelineItem(timelineItem.id)
      }

      console.log(`✅ 已清理 ${relatedTimelineItems.length} 个相关时间轴项目`)
    } catch (error) {
      console.error(`❌ 清理相关时间轴项目失败: ${mediaItemId}`, error)
    }
  }

  assetModule.registerFamilyHandler('media', {
    cleanupRuntime: async (asset) => {
      if (!isMediaAsset(asset)) return
      await cleanupRelatedTimelineItems(asset.id)
      forgetPreparedMediaFile(asset.id)
      await disposeBunnyObjects(asset.runtime.bunny).catch((error) => {
        console.warn('释放素材解码资源失败', error)
      })
      delete asset.runtime.bunny
      if (asset.source.type === 'linked-file') delete asset.source.checkedFile
    },
  })

  return {
    mediaItems,

    // 媒体查询
    getMediaItem,
    getAllMediaItems: () => [...mediaItems.value],

    // 元数据
    updateMediaItemMetadata,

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

export type UnifiedMediaModule = ReturnType<typeof createUnifiedMediaModule>

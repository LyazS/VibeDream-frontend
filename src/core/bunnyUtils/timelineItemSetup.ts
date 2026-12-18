import { MaskedClipRuntime } from '@/core/segmentation/runtime'
import { markRaw } from 'vue'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import { createTimelineClipRuntime } from '@/core/timelineitem/runtime/createTimelineClipRuntime'

/**
 * 为时间轴项目创建对应的媒体读取运行时。
 * 运行时资源与时间轴项目绑定，导出和截帧会在自己的项目副本上重新创建。
 */
export async function setupTimelineItemBunny(
  timelineItem: UnifiedTimelineItemData,
  mediaItem?: UnifiedMediaItemData,
): Promise<void> {
  try {
    await cleanupTimelineItemBunny(timelineItem)

    switch (timelineItem.mediaType) {
      case 'video':
      case 'audio': {
        if (!mediaItem || !mediaItem.runtime.bunny?.bunnyMedia) {
          throw new Error('音视频类型需要 mediaItem.runtime.bunny.bunnyMedia 存在')
        }

        const bunnyMedia = mediaItem.runtime.bunny.bunnyMedia
        await bunnyMedia.ready
        const clipRuntime = createTimelineClipRuntime({
          mediaType: timelineItem.mediaType,
          bunnyMedia,
          timeRange: timelineItem.timeRange,
        })
        timelineItem.runtime.clipRuntime = markRaw(clipRuntime)
        break
      }

      case 'image': {
        const imageBitmap = mediaItem?.runtime.bunny?.imageClip
        if (!imageBitmap) {
          throw new Error('图片类型需要 mediaItem.runtime.bunny.imageClip 存在')
        }

        timelineItem.runtime.clipRuntime = markRaw(
          createTimelineClipRuntime({
            mediaType: 'image',
            imageBitmap,
            timeRange: timelineItem.timeRange,
          }),
        )
        break
      }

      default:
        throw new Error(`不支持的媒体类型: ${timelineItem.mediaType}`)
    }
    if (mediaItem && timelineItem.runtime.clipRuntime?.capabilities.visual) {
      timelineItem.runtime.clipRuntime = markRaw(
        new MaskedClipRuntime(timelineItem.runtime.clipRuntime, timelineItem, mediaItem),
      )
    }
  } catch (error) {
    console.error('❌ [timelineItemSetup] 创建时间轴片段运行时失败:', error)
    throw error
  }
}

/** 清理时间轴项目的媒体读取运行时。 */
export async function cleanupTimelineItemBunny(
  timelineItem: UnifiedTimelineItemData,
): Promise<void> {
  const clipRuntime = timelineItem.runtime.clipRuntime
  timelineItem.runtime.clipRuntime = undefined
  await clipRuntime?.dispose()
}

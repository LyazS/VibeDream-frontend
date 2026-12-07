import { RENDERER_FPS } from '@/core/mediabunny/constant'

interface ExportTimelineRangeItem {
  timeRange: {
    timelineEndTime: number
  }
}

/**
 * 计算成片导出的总帧数。
 *
 * 媒体项和效果项共享时间轴范围语义，效果项可能晚于最后一个媒体项。
 * 两者都必须参与计算，否则效果尾部或纯效果工程会被截断。
 */
export function calculateExportTotalFrames(
  timelineItems: readonly ExportTimelineRangeItem[],
  customEffectItems: readonly ExportTimelineRangeItem[],
  frameRate: number,
): number {
  let maxEndTimeIn30fps = 0
  for (const items of [timelineItems, customEffectItems]) {
    for (const item of items) {
      if (item.timeRange.timelineEndTime > maxEndTimeIn30fps) {
        maxEndTimeIn30fps = item.timeRange.timelineEndTime
      }
    }
  }

  if (frameRate === RENDERER_FPS) return maxEndTimeIn30fps

  const durationInSeconds = maxEndTimeIn30fps / RENDERER_FPS
  return Math.ceil(durationInSeconds * frameRate)
}

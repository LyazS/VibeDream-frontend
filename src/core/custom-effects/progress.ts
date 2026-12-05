import type { CustomEffectTimelineItemData } from './types'

/**
 * 效果项的第一个有效帧为 0，最后一个有效帧（右开区间前一帧）为 1。
 */
export function computeCustomEffectProgress(
  item: Pick<CustomEffectTimelineItemData, 'timeRange'>,
  currentFrame: number,
): number {
  const { timelineStartTime, timelineEndTime } = item.timeRange
  const duration = timelineEndTime - timelineStartTime
  if (duration <= 0) return 0

  const localFrame = Math.max(0, Math.min(duration - 1, currentFrame - timelineStartTime))
  return duration <= 1 ? 1 : localFrame / (duration - 1)
}

export function isCustomEffectItemVisibleAtFrame(
  item: Pick<CustomEffectTimelineItemData, 'timeRange'>,
  currentFrame: number,
): boolean {
  return (
    currentFrame >= item.timeRange.timelineStartTime &&
    currentFrame < item.timeRange.timelineEndTime
  )
}

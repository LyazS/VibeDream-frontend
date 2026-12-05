import type { UnifiedTimeRange } from '@/core/types/timeRange'
import { generateTimelineItemId } from '@/core/utils/idGenerator'
import type { CustomEffectTimelineItemData } from './types'
import { CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES } from './types'

export function createCustomEffectTimeRange(
  startFrame: number,
  durationFrames: number = CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES,
): UnifiedTimeRange {
  const start = Math.max(0, Math.round(startFrame))
  const duration = Math.max(1, Math.round(durationFrames))
  return {
    timelineStartTime: start,
    timelineEndTime: start + duration,
    clipStartTime: 0,
    clipEndTime: duration,
  }
}

export function createCustomEffectTimelineItem(input: {
  effectDirectoryId: string
  trackId: string
  startFrame: number
  durationFrames?: number
  effectParams?: Record<string, unknown>
}): CustomEffectTimelineItemData {
  return {
    id: generateTimelineItemId(),
    itemKind: 'custom-effect',
    effectDirectoryId: input.effectDirectoryId,
    trackId: input.trackId,
    timelineStatus: 'loading',
    timeRange: createCustomEffectTimeRange(input.startFrame, input.durationFrames),
    effectParams: input.effectParams,
    runtime: { isInitialized: false },
  }
}

export function cloneCustomEffectTimelineItem(
  item: CustomEffectTimelineItemData,
): CustomEffectTimelineItemData {
  return {
    id: item.id,
    itemKind: 'custom-effect',
    effectDirectoryId: item.effectDirectoryId,
    trackId: item.trackId,
    timelineStatus: 'loading',
    timeRange: { ...item.timeRange },
    effectParams: item.effectParams ? { ...item.effectParams } : undefined,
    runtime: { isInitialized: false },
  }
}

/** 复制效果项：显式生成新 ID，默认放到原项结束位置。 */
export function createCustomEffectDuplicate(
  item: CustomEffectTimelineItemData,
  startFrame: number = item.timeRange.timelineEndTime,
): CustomEffectTimelineItemData {
  const duration = Math.max(1, item.timeRange.timelineEndTime - item.timeRange.timelineStartTime)
  const start = Math.max(0, Math.round(startFrame))
  return {
    ...cloneCustomEffectTimelineItem(item),
    id: generateTimelineItemId(),
    timeRange: {
      timelineStartTime: start,
      timelineEndTime: start + duration,
      clipStartTime: 0,
      clipEndTime: duration,
    },
  }
}

/** 拆分后的右片段从自己的局部时间重新开始，因此 clip 范围重置为 [0, duration]。 */
export function createCustomEffectSplitRight(
  item: CustomEffectTimelineItemData,
  splitFrame: number,
): CustomEffectTimelineItemData {
  const rightDuration = item.timeRange.timelineEndTime - splitFrame
  return {
    ...cloneCustomEffectTimelineItem(item),
    id: generateTimelineItemId(),
    timeRange: {
      timelineStartTime: splitFrame,
      timelineEndTime: item.timeRange.timelineEndTime,
      clipStartTime: 0,
      clipEndTime: Math.max(1, rightDuration),
    },
  }
}

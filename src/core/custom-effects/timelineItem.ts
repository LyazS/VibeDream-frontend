import { cloneDeep } from 'lodash'
import { copyCustomEffectTimeRange } from './timing'
import { generateTimelineItemId } from '@/core/utils/idGenerator'
import type { CustomEffectTimeRange, CustomEffectTimelineItemData } from './types'
import { CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES } from './types'

export function createCustomEffectTimeRange(
  startFrame: number,
  durationFrames: number = CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES,
): CustomEffectTimeRange {
  const start = Math.max(0, Math.round(startFrame))
  const duration = Math.max(1, Math.round(durationFrames))
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(start + duration)) {
    throw new RangeError('自定义效果起止帧无效')
  }
  return {
    timelineStartTime: start,
    timelineEndTime: start + duration,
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
    effectParams: cloneDeep(input.effectParams),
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
    timeRange: copyCustomEffectTimeRange(item.timeRange, item.id),
    effectParams: cloneDeep(item.effectParams),
    runtime: { isInitialized: false },
  }
}

/** 复制效果项：显式生成新 ID，默认放到原项结束位置。 */
export function createCustomEffectDuplicate(
  item: CustomEffectTimelineItemData,
  startFrame: number = item.timeRange.timelineEndTime,
): CustomEffectTimelineItemData {
  const duration = item.timeRange.timelineEndTime - item.timeRange.timelineStartTime
  return {
    ...cloneCustomEffectTimelineItem(item),
    id: generateTimelineItemId(),
    timeRange: createCustomEffectTimeRange(startFrame, duration),
  }
}

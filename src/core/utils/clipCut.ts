import type { UnifiedTimeRange } from '@/core/types/timeRange'

export interface ClipCut {
  timelineFrame: number
  sourceFrame: number
}

/** 保留输入侧的绝对帧，只在映射到另一侧时取整，防止变速片段往返转换丢帧。 */
export function resolveClipCut(
  range: UnifiedTimeRange,
  frame: number,
  timeBase: 'source' | 'timeline',
): ClipCut {
  const { timelineStartTime, timelineEndTime, clipStartTime, clipEndTime } = range
  const timelineDuration = timelineEndTime - timelineStartTime
  const sourceDuration = clipEndTime - clipStartTime
  if (timeBase === 'source') {
    return {
      sourceFrame: frame,
      timelineFrame:
        timelineStartTime +
        Math.round(((frame - clipStartTime) * timelineDuration) / sourceDuration),
    }
  }
  return {
    timelineFrame: frame,
    sourceFrame:
      clipStartTime + Math.round(((frame - timelineStartTime) * sourceDuration) / timelineDuration),
  }
}

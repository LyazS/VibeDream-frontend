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

/** 慢放可能将多个工程帧映射到同一源帧。只保留源区间内部的切点。 */
export function sourceSceneCuts(range: UnifiedTimeRange, frames: number[]) {
  const cuts = new Set<number>()
  for (const frame of frames) {
    const { sourceFrame } = resolveClipCut(range, frame, 'timeline')
    if (sourceFrame > range.clipStartTime && sourceFrame < range.clipEndTime) cuts.add(sourceFrame)
  }
  return [...cuts].sort((a, b) => a - b)
}

/** 两侧切点均须严格递增，返回首个碰撞或越界的输入帧。 */
export function resolveSplitCuts(
  range: UnifiedTimeRange,
  frames: number[],
  timeBase: 'source' | 'timeline',
  hasSource: boolean,
) {
  const cuts: ClipCut[] = []
  let lastTimeline = range.timelineStartTime
  let lastSource = range.clipStartTime
  for (const frame of [...new Set(frames)].sort((a, b) => a - b)) {
    const cut = resolveClipCut(range, frame, timeBase)
    if (
      !(cut.timelineFrame > lastTimeline && cut.timelineFrame < range.timelineEndTime) ||
      (hasSource && !(cut.sourceFrame > lastSource && cut.sourceFrame < range.clipEndTime))
    )
      return { invalid: frame }
    cuts.push(cut)
    lastTimeline = cut.timelineFrame
    lastSource = cut.sourceFrame
  }
  return { cuts }
}

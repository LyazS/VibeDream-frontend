export interface UnifiedTimeRange {
  /** 时间轴开始时间（帧数） - 在整个项目时间轴上的开始位置 */
  timelineStartTime: number
  /** 时间轴结束时间（帧数，右开） - 在整个项目时间轴上的结束位置 */
  timelineEndTime: number
  /** 素材内部开始时间（帧数） - 从素材的哪个帧开始播放 */
  clipStartTime: number
  /** 素材内部结束时间（帧数，右开） - 播放到素材的哪个帧结束 */
  clipEndTime: number
}

/** 截帧与效果纹理槽位都按左闭右开的工程帧区间取源。 */
export function includesTimelineFrame(range: Readonly<UnifiedTimeRange>, frame: number): boolean {
  return frame >= range.timelineStartTime && frame < range.timelineEndTime
}

export function areUnifiedTimeRangesEqual(
  left: Readonly<UnifiedTimeRange>,
  right: Readonly<UnifiedTimeRange>,
): boolean {
  return (
    left.timelineStartTime === right.timelineStartTime &&
    left.timelineEndTime === right.timelineEndTime &&
    left.clipStartTime === right.clipStartTime &&
    left.clipEndTime === right.clipEndTime
  )
}

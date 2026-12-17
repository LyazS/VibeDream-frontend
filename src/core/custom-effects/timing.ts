import type {
  CustomEffectTimeRange,
  CustomEffectTiming,
  CustomEffectTimelineItemData,
} from './types'

/** 工程读入和快照边界严格检查，禁止隐式迁移媒体入出点。 */
export function assertCustomEffectTimeRange(
  range: unknown,
  itemId: string,
): asserts range is CustomEffectTimeRange {
  const prefix = `自定义效果项 ${itemId} 的 timeRange 无效`
  if (!range || typeof range !== 'object' || Array.isArray(range)) {
    throw new Error(`${prefix}，需要起止帧对象`)
  }
  const extra = Object.keys(range).filter(
    (key) => key !== 'timelineStartTime' && key !== 'timelineEndTime',
  )
  if (extra.length) throw new Error(`${prefix}，不支持字段 ${extra.join(', ')}`)
  const { timelineStartTime: start, timelineEndTime: end } = range as Partial<CustomEffectTimeRange>
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end)
  ) {
    throw new Error(`${prefix}，timelineStartTime 和 timelineEndTime 必须为整数帧`)
  }
  if (start < 0 || end <= start) throw new Error(`${prefix}，须满足 0 <= start < end`)
}

export function validateCustomEffectRanges(items: readonly CustomEffectTimelineItemData[]): void {
  for (const item of items) assertCustomEffectTimeRange(item.timeRange, item.id)
}

export function copyCustomEffectTimeRange(
  range: CustomEffectTimeRange,
  itemId: string,
): CustomEffectTimeRange {
  assertCustomEffectTimeRange(range, itemId)
  return { timelineStartTime: range.timelineStartTime, timelineEndTime: range.timelineEndTime }
}

/** 调用前已筛选活跃项。只有编辑器选中尾边界预览会传入 end。 */
export function computeCustomEffectTiming(
  range: CustomEffectTimeRange,
  currentFrame: number,
  fps: number,
): CustomEffectTiming {
  const { timelineStartTime: start, timelineEndTime: end } = range
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) {
    throw new RangeError('效果区间必须满足 0 <= start < end 且为整数帧')
  }
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError('fps 必须大于 0')
  if (!Number.isSafeInteger(currentFrame) || currentFrame < start || currentFrame > end) {
    throw new RangeError('效果采样帧超出区间或非整数')
  }
  const timelineFrame = currentFrame === end ? end - 1 : currentFrame
  const frame = timelineFrame - start
  const durationFrames = end - start
  return {
    timelineFrame,
    frame,
    durationFrames,
    fps,
    time: frame / fps,
    duration: durationFrames / fps,
    progress: durationFrames === 1 ? 1 : frame / (durationFrames - 1),
  }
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

/** 仅暂停预览使用。整幅画面按同一工程帧准备，播放头和离屏渲染不受影响。 */
export function effectPreviewFrame(
  frame: number,
  selected: CustomEffectTimelineItemData | undefined,
  playing: boolean,
  isVisible: (trackId: string) => boolean,
) {
  if (
    !playing &&
    selected &&
    selected.timelineStatus !== 'error' &&
    frame === selected.timeRange.timelineEndTime &&
    isVisible(selected.trackId)
  )
    return frame - 1
  return frame
}

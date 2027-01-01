import type {
  TimelineMarker,
  UnifiedTimelineItemData,
} from '@/core/timelineitem/model/timelineItem'
import type { UnifiedTimeRange } from '@/core/types/timeRange'

export interface ResolvedTimelineMarker extends TimelineMarker {
  /** 当前片段中的时间轴本地偏移量，由 sourceFrame 派生。 */
  offsetFrames: number
}

function getTimelineDuration(timeRange: UnifiedTimeRange): number {
  return Math.max(0, timeRange.timelineEndTime - timeRange.timelineStartTime)
}

function getSourceDuration(timeRange: UnifiedTimeRange): number {
  return Math.max(0, timeRange.clipEndTime - timeRange.clipStartTime)
}

function sourceFrameToTimelineOffset(
  timeRange: UnifiedTimeRange,
  sourceFrame: number,
): number | undefined {
  const sourceDurationFrames = getSourceDuration(timeRange)
  const timelineDurationFrames = getTimelineDuration(timeRange)
  if (
    sourceDurationFrames <= 0 ||
    timelineDurationFrames <= 0 ||
    sourceFrame < timeRange.clipStartTime ||
    sourceFrame >= timeRange.clipEndTime
  ) {
    return undefined
  }

  return Math.round(
    ((sourceFrame - timeRange.clipStartTime) / sourceDurationFrames) * timelineDurationFrames,
  )
}

function timelineOffsetToSourceFrame(
  timeRange: UnifiedTimeRange,
  timelineOffset: number,
  allowEndBoundary: boolean,
): number | undefined {
  const sourceDurationFrames = getSourceDuration(timeRange)
  const timelineDurationFrames = getTimelineDuration(timeRange)
  if (
    !Number.isInteger(timelineOffset) ||
    timelineOffset < 0 ||
    timelineOffset > timelineDurationFrames ||
    (!allowEndBoundary && timelineOffset === timelineDurationFrames) ||
    sourceDurationFrames <= 0 ||
    timelineDurationFrames <= 0
  ) {
    return undefined
  }

  const sourceFrame = Math.round(
    timeRange.clipStartTime + (timelineOffset / timelineDurationFrames) * sourceDurationFrames,
  )
  return Math.min(timeRange.clipEndTime - 1, Math.max(timeRange.clipStartTime, sourceFrame))
}

/**
 * Normalizes source-frame manual markers. Legacy numeric values are interpreted as
 * timeline-local offsets only when the time range from which they came is provided.
 */
export function normalizeTimelineMarkers(
  markers: unknown,
  legacyTimeRange?: UnifiedTimeRange,
): TimelineMarker[] {
  if (!Array.isArray(markers)) {
    return []
  }

  const markerBySourceFrame = new Map<number, TimelineMarker>()
  for (const marker of markers) {
    const sourceFrame =
      typeof marker === 'number'
        ? legacyTimeRange
          ? timelineOffsetToSourceFrame(legacyTimeRange, marker, true)
          : undefined
        : marker && typeof marker === 'object' && Number.isInteger(marker.sourceFrame)
          ? marker.sourceFrame
          : undefined
    if (sourceFrame === undefined || sourceFrame < 0) {
      continue
    }

    markerBySourceFrame.set(Math.floor(sourceFrame), { sourceFrame: Math.floor(sourceFrame) })
  }

  return Array.from(markerBySourceFrame.values()).sort(
    (left, right) => left.sourceFrame - right.sourceFrame,
  )
}

export function cloneTimelineMarkers(markers: unknown): TimelineMarker[] {
  return normalizeTimelineMarkers(markers).map((marker) => ({ ...marker }))
}

/** Returns the source frame corresponding to an editable timeline frame in the item. */
export function timelineFrameToSourceFrame(
  item: UnifiedTimelineItemData,
  absoluteTimelineFrame: number,
): number | undefined {
  const { timelineStartTime, timelineEndTime } = item.timeRange
  if (absoluteTimelineFrame < timelineStartTime || absoluteTimelineFrame >= timelineEndTime) {
    return undefined
  }

  return timelineOffsetToSourceFrame(
    item.timeRange,
    absoluteTimelineFrame - timelineStartTime,
    false,
  )
}

/** Resolves manual source-frame markers to the current clip-local timeline offsets. */
export function resolveTimelineMarkersForTimelineItem(
  item: UnifiedTimelineItemData,
): ResolvedTimelineMarker[] {
  const markerByOffset = new Map<number, ResolvedTimelineMarker>()
  for (const marker of normalizeTimelineMarkers(item.markers, item.timeRange)) {
    const offsetFrames = sourceFrameToTimelineOffset(item.timeRange, marker.sourceFrame)
    if (offsetFrames === undefined || markerByOffset.has(offsetFrames)) {
      continue
    }

    markerByOffset.set(offsetFrames, { ...marker, offsetFrames })
  }

  return Array.from(markerByOffset.values()).sort(
    (left, right) => left.offsetFrames - right.offsetFrames,
  )
}

/** Returns every source-frame marker currently rendered at an absolute timeline frame. */
export function getTimelineMarkerSourceFramesAtTimelineFrame(
  item: UnifiedTimelineItemData,
  absoluteTimelineFrame: number,
): number[] {
  const timelineOffset = absoluteTimelineFrame - item.timeRange.timelineStartTime
  if (timelineOffset < 0 || timelineOffset >= getTimelineDuration(item.timeRange)) {
    return []
  }

  return normalizeTimelineMarkers(item.markers, item.timeRange)
    .filter(
      (marker) =>
        sourceFrameToTimelineOffset(item.timeRange, marker.sourceFrame) === timelineOffset,
    )
    .map((marker) => marker.sourceFrame)
}

export function getVisibleTimelineMarkers(item: UnifiedTimelineItemData): number[] {
  return resolveTimelineMarkersForTimelineItem(item).map((marker) => marker.offsetFrames)
}

/** Snapping follows exactly the markers shown on the clip. */
export const getSnapTimelineMarkerOffsets = getVisibleTimelineMarkers

/** Converts one clip-local marker offset to its absolute timeline frame. */
export function timelineMarkerToAbsoluteFrame(
  item: UnifiedTimelineItemData,
  markerOffset: number,
): number {
  return item.timeRange.timelineStartTime + markerOffset
}

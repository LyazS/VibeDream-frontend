/**
 * NLE 语义的单边 Trim/Extend 命令。
 * Trim 会移动时间轴边界，并对音视频同步移动 source in/out 以保持当前倍速。
 */

import { generateCommandId } from '@/core/utils/idGenerator'
import type { SimpleCommand } from '@/core/modules/commands/types'
import type {
  AIMarks,
  TimelineMarker,
  UnifiedTimelineItemData,
} from '@/core/timelineitem/model/timelineItem'
import type { MediaType, UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import {
  cloneAIMarks,
  cloneTimelineMarkers,
  normalizeTimelineMarkers,
} from '@/core/utils/timelineMarkerUtils'
import { historyLabels } from '@/core/modules/historyLabel'

export type TrimTimelineItemSide = 'start' | 'end'

const MIN_DURATION_FRAMES = 1

function isSourceBackedMediaType(mediaType: MediaType): boolean {
  return mediaType === 'video' || mediaType === 'audio'
}

function getTimelineDuration(timeRange: UnifiedTimeRange): number {
  return timeRange.timelineEndTime - timeRange.timelineStartTime
}

function getSourceDuration(timeRange: UnifiedTimeRange): number {
  return timeRange.clipEndTime - timeRange.clipStartTime
}

function calculateTrimTimeRange(params: {
  item: UnifiedTimelineItemData<MediaType>
  mediaItem?: UnifiedMediaItemData
  side: TrimTimelineItemSide
  targetBoundaryFrame: number
}): UnifiedTimeRange {
  const { item, mediaItem, side } = params
  const current = item.timeRange
  const timelineDuration = getTimelineDuration(current)
  const sourceDuration = getSourceDuration(current)
  const next: UnifiedTimeRange = { ...current }

  if (side === 'start') {
    const maxStart = current.timelineEndTime - MIN_DURATION_FRAMES
    let targetStart = Math.min(params.targetBoundaryFrame, maxStart)
    targetStart = Math.max(0, targetStart)

    if (isSourceBackedMediaType(item.mediaType) && timelineDuration > 0) {
      const playbackRate = sourceDuration / timelineDuration
      const minStartBySource = current.timelineStartTime - current.clipStartTime / playbackRate
      targetStart = Math.max(targetStart, Math.ceil(minStartBySource))
      const sourceDelta = Math.round((targetStart - current.timelineStartTime) * playbackRate)
      next.clipStartTime = current.clipStartTime + sourceDelta
    }

    next.timelineStartTime = targetStart
  } else {
    const minEnd = current.timelineStartTime + MIN_DURATION_FRAMES
    let targetEnd = Math.max(params.targetBoundaryFrame, minEnd)

    if (isSourceBackedMediaType(item.mediaType) && timelineDuration > 0) {
      const playbackRate = sourceDuration / timelineDuration
      const mediaDuration = mediaItem?.duration
      if (typeof mediaDuration === 'number' && Number.isFinite(mediaDuration)) {
        const maxEndBySource =
          current.timelineEndTime + (mediaDuration - current.clipEndTime) / playbackRate
        targetEnd = Math.min(targetEnd, Math.floor(maxEndBySource))
      }
      const sourceDelta = Math.round((targetEnd - current.timelineEndTime) * playbackRate)
      next.clipEndTime = current.clipEndTime + sourceDelta
    }

    next.timelineEndTime = targetEnd
  }

  if (isSourceBackedMediaType(item.mediaType)) {
    next.clipStartTime = Math.max(0, next.clipStartTime)
    if (typeof mediaItem?.duration === 'number' && Number.isFinite(mediaItem.duration)) {
      next.clipEndTime = Math.min(mediaItem.duration, next.clipEndTime)
    }
    if (next.clipStartTime >= next.clipEndTime) {
      if (side === 'start') {
        next.clipStartTime = Math.max(0, next.clipEndTime - MIN_DURATION_FRAMES)
      } else {
        const maxClipEnd =
          typeof mediaItem?.duration === 'number' && Number.isFinite(mediaItem.duration)
            ? mediaItem.duration
            : next.clipStartTime + MIN_DURATION_FRAMES
        next.clipEndTime = Math.min(maxClipEnd, next.clipStartTime + MIN_DURATION_FRAMES)
      }
    }
  }

  return next
}

/**
 * 导出纯计算函数，便于后续补充细粒度单测。
 */
export function calculateTrimTimelineItemTimeRange(params: {
  item: UnifiedTimelineItemData<MediaType>
  mediaItem?: UnifiedMediaItemData
  side: TrimTimelineItemSide
  targetBoundaryFrame: number
}): UnifiedTimeRange {
  return calculateTrimTimeRange(params)
}

export class TrimTimelineItemCommand implements SimpleCommand {
  public readonly id: string
  public readonly historyLabel: ReturnType<typeof historyLabels.trimTimelineItem>
  private originalTimeRange: UnifiedTimeRange
  private originalMarkers: TimelineMarker[]
  private originalAIMarks: AIMarks | undefined
  private newTimeRange: UnifiedTimeRange
  private nextMarkers: TimelineMarker[]
  private nextAIMarks: AIMarks | undefined
  private _isDisposed = false

  constructor(
    private timelineItemId: string,
    originalTimelineItem: UnifiedTimelineItemData<MediaType>,
    side: TrimTimelineItemSide,
    targetBoundaryFrame: number,
    private timelineModule: {
      getTimelineItem: (id: string) => UnifiedTimelineItemData<MediaType> | undefined
      setTimelineItemTimeRangeForCmd: (id: string, timeRange: Partial<UnifiedTimeRange>) => void
    },
    private mediaModule: {
      getMediaItem: (id: string | null) => UnifiedMediaItemData | undefined
    },
  ) {
    this.id = generateCommandId()
    this.originalTimeRange = { ...originalTimelineItem.timeRange }
    this.originalMarkers = normalizeTimelineMarkers(
      originalTimelineItem.markers,
      this.originalTimeRange,
    )
    this.originalAIMarks = cloneAIMarks(originalTimelineItem.aiMarks)

    const mediaItem = this.mediaModule.getMediaItem(originalTimelineItem.mediaItemId)
    this.newTimeRange = calculateTrimTimeRange({
      item: originalTimelineItem,
      mediaItem,
      side,
      targetBoundaryFrame,
    })

    this.nextMarkers = cloneTimelineMarkers(this.originalMarkers)
    this.nextAIMarks = cloneAIMarks(this.originalAIMarks)

    this.historyLabel = historyLabels.trimTimelineItem(mediaItem?.name)
  }

  private applyState(
    timeRange: UnifiedTimeRange,
    markers: TimelineMarker[],
    aiMarks: AIMarks | undefined,
  ): void {
    const timelineItem = this.timelineModule.getTimelineItem(this.timelineItemId)
    if (!timelineItem) {
      throw new Error(`找不到时间轴项目: ${this.timelineItemId}`)
    }

    this.timelineModule.setTimelineItemTimeRangeForCmd(this.timelineItemId, timeRange)
    timelineItem.markers = cloneTimelineMarkers(markers)
    timelineItem.aiMarks = cloneAIMarks(aiMarks)
  }

  async execute(): Promise<void> {
    this.applyState(this.newTimeRange, this.nextMarkers, this.nextAIMarks)
  }

  async undo(): Promise<void> {
    this.applyState(this.originalTimeRange, this.originalMarkers, this.originalAIMarks)
  }

  get isDisposed(): boolean {
    return this._isDisposed
  }

  dispose(): void {
    this._isDisposed = true
  }
}

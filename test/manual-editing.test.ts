import { describe, expect, it } from 'vitest'
import {
  assertApiCapabilityEnabled,
  enabledApiCapabilities,
  ApiCapabilityDisabledError,
} from '@/config/apiCapabilities'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { TrimTimelineItemCommand } from '@/core/modules/commands/TrimTimelineItemCommand'
import { ResizeTimelineItemCommand } from '@/core/modules/commands/ResizeTimelineItemCommand'
import {
  getSnapTimelineMarkerOffsets,
  getVisibleTimelineMarkers,
  getTimelineMarkerSourceFramesAtTimelineFrame,
} from '@/core/utils/timelineMarkerUtils'

describe('manual editing without Agent', () => {
  it('blocks retired endpoints even when ordinary media and other calls are enabled', () => {
    expect(enabledApiCapabilities.has('agent')).toBe(false)
    expect(() => assertApiCapabilityEnabled('/api/media/files')).not.toThrow()
    expect(() => assertApiCapabilityEnabled('/api/misc')).not.toThrow()
    for (const url of [
      '/api/media/indexing/resolve',
      '/api/media/indexing/submit',
      '/api/media/indexing/clear?scope=all',
      '/api/ai/tasks',
      '/api/ai/tasks/task-1/cancel',
      'https://example.invalid/api/providers/dashscope/uploads/policy',
    ])
      expect(() => assertApiCapabilityEnabled(url)).toThrow(ApiCapabilityDisabledError)
  })

  it('keeps source markers aligned with the displayed and snapped frames through trim and resize undo', async () => {
    const clip: UnifiedTimelineItemData<'audio'> = {
      id: 'clip',
      itemKind: 'media',
      mediaItemId: 'file',
      mediaType: 'audio',
      trackId: 'a',
      timelineStatus: 'ready',
      timeRange: { clipStartTime: 30, clipEndTime: 90, timelineStartTime: 10, timelineEndTime: 40 },
      runtime: { isInitialized: true },
      markers: [32, 50, 70, 90].map((sourceFrame) => ({ sourceFrame })),
      baseRenderConfig: { audio: { volume: 1, isMuted: false } },
    }
    const timeline = {
      getTimelineItem: () => clip,
      setTimelineItemTimeRangeForCmd: (_id: string, range: Partial<typeof clip.timeRange>) =>
        Object.assign(clip.timeRange, range),
    }
    const media = { getMediaItem: () => undefined }
    const check = (offsets: number[]) => {
      expect(getVisibleTimelineMarkers(clip)).toEqual(offsets)
      expect(getSnapTimelineMarkerOffsets(clip)).toEqual(offsets)
      expect(clip.markers?.map((marker) => marker.sourceFrame)).toEqual([32, 50, 70, 90])
    }
    check([1, 10, 20])
    const trim = new TrimTimelineItemCommand(clip.id, clip, 'start', 20, timeline, media)
    await trim.execute()
    check([0, 10])
    expect(getTimelineMarkerSourceFramesAtTimelineFrame(clip, 20)).toEqual([50])
    const resize = new ResizeTimelineItemCommand(
      clip.id,
      clip.timeRange,
      { ...clip.timeRange, timelineEndTime: 60 },
      timeline,
      media,
    )
    await resize.execute()
    check([0, 20])
    await resize.undo()
    check([0, 10])
    await trim.undo()
    check([1, 10, 20])
  })
})

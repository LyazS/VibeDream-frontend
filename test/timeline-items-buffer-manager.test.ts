import { describe, expect, it, vi } from 'vitest'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { TimelineClipRuntime } from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { TimelineItemsBufferManager } from '@/core/mediabunny/TimelineItemsBufferManager'

function createVideoItem(
  id: string,
  runtime: Pick<TimelineClipRuntime, 'prepare'>,
): UnifiedTimelineItemData<'video'> {
  return {
    id,
    mediaItemId: 'media-item',
    trackId: 'track',
    mediaType: 'video',
    timelineStatus: 'ready',
    timeRange: {
      timelineStartTime: 0,
      timelineEndTime: 30,
      clipStartTime: 0,
      clipEndTime: 30,
    },
    baseRenderConfig: { visual: {} },
    runtime: {
      isInitialized: true,
      clipRuntime: runtime as TimelineClipRuntime,
    },
  }
}

describe('TimelineItemsBufferManager', () => {
  it('re-prepares a clip after its prepared state is invalidated', async () => {
    const prepare = vi.fn(async () => {})
    const item = createVideoItem('clip', { prepare })
    const manager = new TimelineItemsBufferManager(30)

    await manager.updateBackBuffer([item], 0)
    manager.getItemsForRendering([item], 0)
    expect(prepare).toHaveBeenCalledOnce()

    manager.invalidatePreparedClips([item.id])
    await manager.updateBackBuffer([item], 1)

    expect(prepare).toHaveBeenCalledTimes(2)
  })

  it('defers preview-resource eviction while a new buffer is preparing', async () => {
    let resolvePrepare!: () => void
    const prepare = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvePrepare = resolve
        }),
    )
    const item = createVideoItem('clip', { prepare })
    const manager = new TimelineItemsBufferManager(30)
    const updatePromise = manager.updateBackBuffer([item], 0)

    expect(manager.getRetainedItemIds(0)).toBeNull()

    resolvePrepare()
    await updatePromise
    manager.getItemsForRendering([item], 0)
    expect(manager.getRetainedItemIds(0)).toEqual(new Set([item.id]))
  })
})

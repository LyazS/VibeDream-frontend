import { afterEach, expect, it, vi } from 'vitest'
import { SnapshotStore } from '@/core/agent/ptc/modules/snapshots/snapshotStore'
import { link, reference } from '@/core/agent/ptc/modules/snapshots/clips'
import { edit } from '@/core/agent/ptc/modules/clip'
import { readVisual } from '@/core/agent/ptc/modules/media'
import { asFailure } from '@/core/agent/ptc/runtime/failure'
import type { CallContext } from '@/core/agent/ptc/runtime/execution'
import { SplitTimelineItemCommand } from '@/core/modules/commands/SplitTimelineItemCommand'
import { createCustomEffectTimelineItem } from '@/core/custom-effects/timelineItem'
import { TimelineItemFactory } from '@/core/timelineitem/runtime/factory'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'

vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: vi.fn() }))
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function image() {
  return {
    id: 'item',
    trackId: 'v',
    mediaItemId: 'photo',
    mediaType: 'image',
    timelineStatus: 'ready',
    timeRange: { timelineStartTime: 0, timelineEndTime: 150, clipStartTime: 0, clipEndTime: 150 },
    runtime: { isInitialized: true },
    baseRenderConfig: { visual: { x: 0 } },
  } as UnifiedTimelineItemData<'image'>
}

it.each(['property', 'marker', 'preview'])(
  'checks the split source at publication after a %s edit',
  async (kind) => {
    const original = image()
    const dispose = vi.fn()
    const replaceTimelineItem = vi.fn()
    vi.spyOn(TimelineItemFactory, 'buildForDag').mockImplementation(
      async ({ originalTimelineItemData }) => {
        const timelineItem = TimelineItemFactory.clone(originalTimelineItemData)
        timelineItem.runtime.clipRuntime = { dispose } as never
        return { success: true, timelineItem }
      },
    )
    const command = new SplitTimelineItemCommand(
      original.id,
      original,
      Array.from({ length: 128 }, (_, i) => i + 1),
      {
        getTimelineItem: () => original,
        replaceTimelineItem,
        addTimelineItem: vi.fn(),
        removeTimelineItem: vi.fn(),
      },
      { getMediaItem: vi.fn() },
      vi.fn(),
      () => {},
      new AbortController().signal,
    )
    setTimeout(() => {
      if (kind === 'property') original.baseRenderConfig.visual.x = 200
      if (kind === 'marker') original.markers = [{ sourceFrame: 10 }]
      if (kind === 'preview') original.runtime.overlay = { visual: { x: 200 } }
    }, 0)
    const failure = await command.execute().catch(asFailure)
    if (kind === 'preview') {
      expect(failure).toBeUndefined()
      expect(replaceTimelineItem).toHaveBeenCalledOnce()
    } else {
      expect(failure).toMatchObject({ code: 'clip_changed' })
      expect(replaceTimelineItem).not.toHaveBeenCalled()
      expect(dispose).toHaveBeenCalledTimes(129)
    }
  },
)

function effect(startFrame: number) {
  return createCustomEffectTimelineItem({ effectDirectoryId: 'fx', trackId: 'effect', startFrame })
}

it.each(['before', 'during'])('processes a stop task %s batch removal', async (timing) => {
  const controller = new AbortController()
  const snapshots = new SnapshotStore()
  const items = Array.from({ length: 200 }, (_, i) => effect(i))
  const listRefs = items.map((item) => link(snapshots, item, reference(item)))
  const stop = () => setTimeout(() => controller.abort(), 0)
  const store = {
    timelineItems: [],
    customEffectItems: items,
    getTimelineItem: () => undefined,
    getCustomEffectItem: vi.fn((id: string) => items.find((item) => item.id === id)),
    removeCustomEffectItem: vi.fn(async (id: string) => {
      if (items.length === 200) stop()
      expect(items.shift()?.id).toBe(id)
    }),
  }
  const context = {
    execution: { store, signal: controller.signal, session: { snapshots } },
    assertActive: () => controller.signal.throwIfAborted(),
  } as unknown as CallContext
  if (timing === 'before') stop()
  await expect(
    edit(context, { name: 'clip.remove', args: [items.slice()], refs: [], listRefs }),
  ).rejects.toMatchObject({ name: 'AbortError' })
  if (timing === 'before') expect(store.getCustomEffectItem).not.toHaveBeenCalled()
  else expect(store.removeCustomEffectItem).toHaveBeenCalled()
  expect(items.length).toBeGreaterThan(0)
})

function frameStore() {
  return {
    videoResolution: { width: 10, height: 10 },
    totalDurationFrames: 150,
    timelineItems: [image()],
    customEffectItems: [effect(0)],
  }
}

it('copies the rendered snapshot even if the editor changes an effect or another clip', async () => {
  const pixels = new Uint8ClampedArray(400)
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return { drawImage: vi.fn(), getImageData: () => ({ data: pixels }) }
      }
    },
  )
  const dispose = vi.fn()
  const store = {
    ...frameStore(),
    createTimelineFrameCaptureSession: vi.fn(() => ({
      renderToCanvas: async () => {
        store.timelineItems[0]!.baseRenderConfig.visual.x = 200
        store.customEffectItems[0]!.effectParams = { mix: 0.7 }
        store.customEffectItems[0]!.runtime = { isInitialized: true }
        store.timelineItems.push({ ...image(), id: 'unrelated' })
        return { width: 10, height: 10 }
      },
      dispose,
    })),
  }
  const { signal } = new AbortController()
  const frame = await readVisual(
    { name: 'media.readVisual', timeline: true, args: [null, 0], refs: [] },
    { store } as never,
    { signal } as never,
    () => signal.throwIfAborted(),
  )
  expect(frame.data).toBe(pixels)
  expect(store.createTimelineFrameCaptureSession).toHaveBeenCalledWith({
    signal,
    frameNumbers: [0],
  })
  expect(dispose).toHaveBeenCalledOnce()
})

it('checks cancellation after rendering and before the full canvas copy', async () => {
  const controller = new AbortController()
  const canvas = vi.fn()
  vi.stubGlobal('OffscreenCanvas', canvas)
  const dispose = vi.fn()
  const store = {
    ...frameStore(),
    createTimelineFrameCaptureSession: () => ({
      renderToCanvas: async () => {
        controller.abort()
        return { width: 10, height: 10 }
      },
      dispose,
    }),
  }
  const { signal } = controller
  await expect(
    readVisual(
      { name: 'media.readVisual', timeline: true, args: [null, 0], refs: [] },
      { store } as never,
      { signal } as never,
      () => signal.throwIfAborted(),
    ),
  ).rejects.toBe(signal.reason)
  expect(canvas).not.toHaveBeenCalled()
  expect(dispose).toHaveBeenCalledOnce()
})

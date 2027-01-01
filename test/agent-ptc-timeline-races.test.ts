import { reactive } from 'vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import { projectMethods } from '@/core/agent/ptc/modules/project'
import { PtcError } from '@/core/agent/ptc/shared/protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { SnapshotStore } from '@/core/agent/ptc/modules/snapshots/snapshotStore'
import {
  link,
  list,
  lookup,
  overlap,
  reference,
  sourceRef,
} from '@/core/agent/ptc/modules/snapshots/clips'
import { tracks } from '@/core/agent/ptc/modules/tracks'
import { edit, readClip } from '@/core/agent/ptc/modules/clip'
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

it('keeps list, media and effect identities in one table and rechecks the captured source', async () => {
  const item = image()
  const effect = { id: 'fx', trackId: 'fx-t', timeRange: item.timeRange, effectDirectoryId: 'd' }
  const snapshots = new SnapshotStore()
  const store = {
    getTimelineItem: (id: string) => (id === item.id ? item : undefined),
    getCustomEffectItem: (id: string) => (id === effect.id ? effect : undefined),
    getMediaItem: () => undefined,
    getDirectory: () => undefined,
  }
  const ctx = { execution: { store, snapshots }, assertActive: vi.fn() } as unknown as CallContext
  const get = async (id: string) => {
    const r = await readClip(ctx, { name: 'clip.get', args: [id, { groups: [] }], refs: [] })
    if ('error' in r) throw r.error
    return r.ref!
  }
  const brief = link(snapshots, item, reference(item))
  const media = await get(item.id)
  const fullEffect = await get(effect.id)
  expect([...snapshots.clips.values()].map((c) => c.kind)).toEqual(['list', 'media', 'effect'])
  expect(() => sourceRef(snapshots, brief)).toThrow(
    expect.objectContaining({ code: 'invalid_snapshot' }),
  )
  expect(() => lookup(snapshots, ctx.execution.store, brief)).toThrow(
    expect.objectContaining({ code: 'invalid_snapshot' }),
  )
  expect(() => sourceRef(snapshots, fullEffect)).toThrow(
    expect.objectContaining({ code: 'unsupported_clip_type' }),
  )
  expect(sourceRef(snapshots, media).identity.deref()).toBe(item)
  expect(lookup(snapshots, ctx.execution.store, fullEffect).item).toBe(effect)
  store.getMediaItem = vi.fn().mockReturnValue({})
  expect(lookup(snapshots, ctx.execution.store, media).options).toEqual({ groups: [] })
  item.mediaItemId = 'new-media'
  expect(() => lookup(snapshots, ctx.execution.store, media)).toThrow(
    expect.objectContaining({ code: 'clip_changed' }),
  )
  snapshots.clear()
  expect(() => sourceRef(snapshots, media)).toThrow(
    expect.objectContaining({ code: 'invalid_snapshot' }),
  )
})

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

it('scans members of the target track only and constructs clip references after filtering', async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    id: 't' + i,
    name: 'T' + i,
    type: 'video',
    isVisible: true,
    isMuted: false,
  }))
  let ids = 0,
    times = 0
  const items = Array.from({ length: 10000 }, (_, i) => ({
    trackId: 't' + (i % 10),
    mediaType: 'video',
    get id() {
      ids++
      return 'c' + i
    },
    get timeRange() {
      times++
      return { timelineStartTime: i * 10, timelineEndTime: i * 10 + 9 }
    },
  }))
  const store = {
    tracks: rows,
    timelineItems: items,
    customEffectItems: [],
    moveTrackWithHistory: vi.fn(async (_id: string, index: number) => {
      rows.splice(index, 0, rows.shift()!)
    }),
    removeTrackWithHistory: vi.fn(),
  }
  const ctx = {
    execution: { store, snapshots: new SnapshotStore(), signal: new AbortController().signal },
    assertActive: vi.fn(),
  } as unknown as CallContext
  const filter = { trackIds: ['t0'], start: 100, stop: 102 }
  const view = await tracks(ctx, {
    name: 'timeline.tracks',
    args: [{ ...filter, includeClips: true }],
    refs: [],
  })
  if ('error' in view) throw view.error
  expect(view.value).toMatchObject([{ id: 't0', clipCount: 1000, clips: [{ id: 'c10' }] }])
  expect({ ids, times }).toEqual({ ids: 1000, times: 1000 })
  ids = times = 0
  const moved = await tracks(ctx, {
    name: 'timeline.moveTrack',
    args: [null, 1],
    refs: [view.links![0]!.ref],
  })
  if ('error' in moved) throw moved.error
  expect(moved.value).toMatchObject({ id: 't0', clipCount: 1000, index: 1 })
  expect({ ids, times }).toEqual({ ids: 1000, times: 0 })
  ids = times = 0
  expect((await list(ctx, { filter })).value).toMatchObject([{ id: 'c10' }])
  expect({ ids, times }).toEqual({ ids: 1, times: 1000 })
  ids = times = 0
  const base = {
    id: 'new',
    trackId: 't0',
    kind: 'clip',
    mediaType: 'video',
    start: 100,
    stop: 102,
  } as const
  expect(overlap(ctx.execution.store, base)).toMatchObject({ overlapClipIds: ['c10'] })
  expect({ ids, times }).toEqual({ ids: 1, times: 1000 })
  // 范围外成员即使沿用同一 ID，换成新对象也不能删除轨道。
  items[0] = { ...items[0]! }
  await expect(
    tracks(ctx, { name: 'timeline.removeTrack', args: [null], refs: [moved.ref!] }),
  ).rejects.toMatchObject({ code: 'match_failed' })
  expect(store.removeTrackWithHistory).not.toHaveBeenCalled()
})

it('keeps track, start and ID order, half-open boundaries and effect clip identities', async () => {
  const item = (id: string, start: number, stop: number, trackId = 'fx') => ({
    id,
    trackId,
    timeRange: { timelineStartTime: start, timelineEndTime: stop },
  })
  const store = {
    tracks: [
      { id: 'fx', type: 'effect' },
      { id: 'v', type: 'video' },
    ],
    customEffectItems: [
      item('z', 10, 13),
      item('outside', 9, 10),
      item('b', 9, 11),
      item('a', 10, 11),
      item('next', 13, 16),
    ],
    timelineItems: [{ ...item('video', 5, 15, 'v'), mediaType: 'video' }],
  }
  const ctx = {
    execution: { store, snapshots: new SnapshotStore(), signal: new AbortController().signal },
    assertActive: vi.fn(),
  } as unknown as CallContext
  const filter = { start: 10, stop: 13 }
  const result = await list(ctx, { filter })
  expect(result.value.map((c) => c.id)).toEqual(['b', 'a', 'z', 'video'])
  expect(
    (await list(ctx, { filter: { ...filter, mediaType: 'video' } })).value.map((c) => c.id),
  ).toEqual(['video'])
  expect(overlap(ctx.execution.store, result.value[2]!)).toMatchObject({
    overlapClipIds: ['b', 'a'],
  })
  const selected = await tracks(ctx, {
    name: 'timeline.tracks',
    args: [{ ...filter, type: 'effect', includeClips: true }],
    refs: [],
  })
  if ('error' in selected) throw selected.error
  expect(selected.value).toMatchObject([{ clipCount: 5, clips: result.value.slice(0, 3) }])
  expect(ctx.execution.snapshots.clips.get(selected.links![1]!.ref)!.identity.deref()).toBe(
    store.customEffectItems[2],
  )
})

it.each([1, 100])('only reads the effect collection when removing %i effects', async (count) => {
  const snapshots = new SnapshotStore()
  const items = Array.from({ length: count }, (_, i) => effect(i))
  const refs = items.map((item) => link(snapshots, item, reference(item)))
  const ids = items.map((item) => item.id)
  const store = {
    get timelineItems(): never {
      throw Error('unexpected ordinary clip traversal')
    },
    getTimelineItem: vi.fn(),
    customEffectItems: items,
    getCustomEffectItem: vi.fn((id: string) => items.find((item) => item.id === id)),
    removeCustomEffectItem: vi.fn(async (id: string) => {
      expect(items.shift()?.id).toBe(id)
    }),
  }
  const ctx = {
    execution: { store, snapshots, signal: new AbortController().signal },
    assertActive() {},
  } as unknown as CallContext
  await expect(edit(ctx, { name: 'clip.remove', args: [null], refs })).resolves.toEqual({
    value: { removedIds: ids },
  })
  expect(store.getTimelineItem).not.toHaveBeenCalled()
  expect(store.getCustomEffectItem).toHaveBeenCalledTimes(count > 64 ? count : count * 2)
  expect(items).toHaveLength(0)
})

it('preflights the entire reference list and checks each target again before removal', async () => {
  const snapshots = new SnapshotStore()
  const items = [effect(0), effect(10)]
  const refs = items.map((item) => link(snapshots, item, reference(item)))
  const store = {
    getTimelineItem: () => undefined,
    getCustomEffectItem: (id: string) => items.find((item) => item.id === id),
    removeCustomEffectItem: vi.fn(async () => {
      items[1] = { ...items[1]! }
    }),
  }
  const ctx = {
    execution: { store, snapshots, signal: new AbortController().signal },
    assertActive: vi.fn(),
  } as unknown as CallContext
  const remove = (refs: (number | null)[]) => edit(ctx, { name: 'clip.remove', args: [null], refs })
  for (const id of [null, 999])
    await expect(remove([refs[0]!, id])).rejects.toMatchObject({ code: 'invalid_snapshot' })
  expect(store.removeCustomEffectItem).not.toHaveBeenCalled()
  await expect(remove([refs[0]!, ...refs])).rejects.toMatchObject({ code: 'clip_changed' })
  expect(store.removeCustomEffectItem).toHaveBeenCalledExactlyOnceWith(items[0]!.id)
})

it.each(['before', 'during'])('processes a stop task %s batch removal', async (timing) => {
  const controller = new AbortController()
  const snapshots = new SnapshotStore()
  const items = Array.from({ length: 200 }, (_, i) => effect(i))
  const refs = items.map((item) => link(snapshots, item, reference(item)))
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
    execution: { store, signal: controller.signal, snapshots },
    assertActive: () => controller.signal.throwIfAborted(),
  } as unknown as CallContext
  if (timing === 'before') stop()
  await expect(edit(context, { name: 'clip.remove', args: [null], refs })).rejects.toMatchObject({
    name: 'AbortError',
  })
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
    { store, signal, assertActive: () => signal.throwIfAborted() } as never,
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
    readVisual({ name: 'media.readVisual', timeline: true, args: [null, 0], refs: [] }, {
      store,
      signal,
      assertActive: () => signal.throwIfAborted(),
    } as never),
  ).rejects.toBe(signal.reason)
  expect(canvas).not.toHaveBeenCalled()
  expect(dispose).toHaveBeenCalledOnce()
})

it.each(['conflict', 'storage', 'business'] as const)(
  'rolls back project updates without hiding %s errors or concurrent edits',
  async (reason) => {
    const store = reactive({
      projectName: 'original',
      projectDescription: 'old',
      videoResolution: { width: 1920, height: 1080 },
      async saveCurrentProject({ assertActive }: { assertActive: () => void }) {
        await Promise.resolve()
        if (reason === 'business') throw new PtcError('unavailable', 'revoked')
        if (reason === 'storage') throw new Error('write failed')
        store.projectName = 'user'
        assertActive()
      },
    })
    const ctx = {
      execution: {
        store,
        snapshots: new SnapshotStore(),
        signal: new AbortController().signal,
        workspace: { assertActive: vi.fn() },
      },
      assertActive: vi.fn(),
    } as unknown as CallContext
    const original = await projectMethods['project.get'].handler(ctx, {
      name: 'project.get',
      args: [],
      refs: [],
    })
    if ('error' in original) throw original.error
    await expect(
      projectMethods['project.update'].handler(ctx, {
        name: 'project.update',
        args: [null, { name: 'script', description: 'edit' }],
        refs: [original.ref!],
      }),
    ).rejects.toMatchObject({
      code: { conflict: 'match_failed', storage: 'persistence_failed', business: 'unavailable' }[
        reason
      ],
    })
    expect(store.projectName).toBe(reason === 'conflict' ? 'user' : 'original')
    expect(store.projectDescription).toBe('old')
  },
)

it('preserves precise effect edits and verifies the same effect before committing without scanning media', async () => {
  let item = {
    id: 'fx',
    trackId: 'fx-t',
    timeRange: { timelineStartTime: 0, timelineEndTime: 15 },
    effectDirectoryId: 'd',
    effectParams: { intensity: 0.5, flip: false },
  }
  const definitions = {
    intensity: { type: 'number', precision: 3, default: 0.5 },
    flip: { type: 'boolean', default: false },
  }
  const store = {
    getTimelineItem: vi.fn(),
    getCustomEffectItem: vi.fn((id: string) => (id === item.id ? item : undefined)),
    getDirectory: () => undefined,
    getCustomEffectParamDefinitions: vi.fn(async () => definitions),
    setCustomEffectParams: vi.fn(async (_: string, params: typeof item.effectParams) => {
      item.effectParams = params
    }),
  }
  vi.mocked(useUnifiedStore).mockReturnValue(store as unknown as ReturnType<typeof useUnifiedStore>)
  const ctx = {
    execution: { store, signal: new AbortController().signal, snapshots: new SnapshotStore() },
    assertActive: vi.fn(),
  } as unknown as CallContext
  await expect(
    readClip(ctx, { name: 'clip.get', args: ['missing'], refs: [] }),
  ).rejects.toMatchObject({ code: 'clip_not_found' })
  const first = await readClip(ctx, { name: 'clip.get', args: ['fx'], refs: [] })
  if ('error' in first) throw first.error
  store.getTimelineItem.mockClear()
  const change = async (ref: number, intensity: number, flip?: boolean) => {
    const result = await edit(ctx, {
      name: 'clip.update',
      args: [
        null,
        { 'effect.intensity': intensity, ...(flip === undefined ? {} : { 'effect.flip': flip }) },
      ],
      refs: [ref],
    })
    if ('error' in result) throw result.error
    return result
  }
  const precise = await change(first.ref!, 0.505)
  expect(precise.value).toMatchObject({ effect: { params: { intensity: 0.505, flip: false } } })
  expect(store.setCustomEffectParams).toHaveBeenCalledWith(
    'fx',
    { intensity: 0.505, flip: false },
    { intensity: 0.5, flip: false },
  )
  await expect(change(first.ref!, 0.9)).rejects.toMatchObject({ toolCode: 'match_failed' })
  await change(precise.ref!, 0.5051)
  expect(store.setCustomEffectParams).toHaveBeenCalledTimes(1)
  const reset = await change(precise.ref!, 0.5)
  const mixed = await change(reset.ref!, 0.505, true)
  expect(mixed.value).toMatchObject({ effect: { params: { intensity: 0.505, flip: true } } })
  store.getCustomEffectParamDefinitions.mockImplementationOnce(async () => {
    item = { ...item }
    return definitions
  })
  await expect(change(mixed.ref!, 0.7)).rejects.toMatchObject({ code: 'clip_changed' })
  expect(store.setCustomEffectParams).toHaveBeenCalledTimes(3)
  expect(store.getTimelineItem).not.toHaveBeenCalled()
})

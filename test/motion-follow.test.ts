import { times, spanUs, us } from './helpers/tracking'
import { smoothTrack } from '@/core/tracking/smoothing'
import { runSmoothing } from '@/core/tracking/smoothingClient'
import {
  createTransformScaleSession,
  getScalePreviewGeometry,
} from '@/core/preview/transformOverlay/interaction'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import { cloneTimelineItem } from '@/core/timelineitem/runtime/factory'
import { getCanvasVisual, getResolvedRenderConfig } from '@/core/timelineitem/queries/render'
import type { UnifiedTimelineItemData as Clip } from '@/core/timelineitem/model/timelineItem'
import {
  applyMotionFollowToConfig,
  orderedMotionBindings,
  orderedMotionClips,
  prepareMotionFollow,
  validMotionFollow,
  sizeReference,
  refreshSizeReferences,
  wouldCreateMotionCycle,
} from '@/core/tracking/motionFollow'
import {
  peekTrackingBox,
  releaseIdleTracks,
  retryFailedTracks,
  waitTrackingIndex,
  waitTrackSampler,
  peekTrackSample,
} from '@/core/tracking/trackCache'
import { readSubjectTrackIndex } from '@/core/tracking/storage'
import { encodeTrack, indexTrackData } from '@/core/tracking/binary'
import type { Box, TrackFrame } from '@/core/tracking/track'
import {
  clearVisualPositionOverlay,
  setVisualPositionOverlay,
} from '@/core/property-system/render-state'

vi.mock('@/core/tracking/smoothingClient', () => ({ runSmoothing: vi.fn() }))
vi.mock('@/core/tracking/storage', () => ({ readSubjectTrackIndex: vi.fn() }))
const load = vi.mocked(readSubjectTrackIndex)
const center = () => [45, 90, 10, 20] as Box

const stubIndex = (boxAt: (frame: number) => Box | undefined = center) => ({
  intervals: [],
  hasLongRun: false,
  read: vi.fn(),
  needsReview: () => false,
  sampleIndex: () => undefined,
  copySamples: () => {
    throw Error('Unexpected smoothing of an empty index')
  },
  sampleAt: boxAt,
})

beforeEach(() => {
  vi.mocked(runSmoothing)
    .mockReset()
    .mockImplementation(async (copy) => smoothTrack(copy()))
  load.mockReset().mockResolvedValue(stubIndex())
})

function fixture() {
  const source = {
    id: 'source',
    mediaType: 'video',
    mediaItemId: 'movie',
    timeRange: { timelineStartTime: 90, timelineEndTime: 180, clipStartTime: 60, clipEndTime: 240 },
    baseRenderConfig: { visual: { x: 100, y: 50, width: 800, height: 400, rotation: 90 } },
    runtime: {},
  } as Clip<'video'>
  const item = {
    id: 'follower',
    mediaType: 'image',
    timeRange: { timelineStartTime: 120, timelineEndTime: 190, clipStartTime: 0, clipEndTime: 70 },
    baseRenderConfig: { visual: { x: 20, y: 40, width: 120, height: 60, rotation: 15 } },
    runtime: {},
    motionFollow: {
      positionSmoothing: 60,
      sizeSmoothing: 70,
      followSize: false,
      enabled: true,
      source: { clipId: 'source', subjectTrackId: 'runner' },
    },
  } as Clip<'image'>
  const media = {
    id: 'movie',
    runtime: { bunny: { bunnyMedia: { width: 100, height: 200, clockwiseRotation: 90 } } },
    metadata: {
      subjectTracks: [{ id: 'runner', name: 'Runner', dataHash: 'v1', ...spanUs(120, 125) }],
    },
  } as UnifiedMediaItemData
  const track = media.metadata!.subjectTracks![0]
  const render = (frame: number, clips: Clip[] = [item, source]) =>
    applyMotionFollowToConfig(orderedMotionBindings(clips), frame, (id) =>
      id === media.id ? media : undefined,
    )
  return { item, source, media, track, render }
}

describe('motion follow', () => {
  it('samples exact sparse source frames at 2x in either seek direction and keeps transforms local', async () => {
    const { item, source, media } = fixture()
    const sample: TrackFrame = { box: [70, 90, 10, 20], score: 0.1 }
    const { blob, stats } = encodeTrack(
      {
        120: sample,
        121: sample,
        124: { ...sample, box: [45, 40, 10, 20] },
      },
      times,
    )
    const index = indexTrackData(await blob.arrayBuffer(), stats)
    expect(index).not.toHaveProperty('frames')
    load.mockResolvedValue(index)
    const apply = await prepareMotionFollow(
      orderedMotionClips([item, { ...item, id: 'copy', runtime: {} }, source], () => true),
      () => media,
    )
    expect(load).toHaveBeenCalledOnce()
    for (const frame of [120, 121, 122, 180, 121, 120]) {
      apply!(frame)
      const visual = getCanvasVisual(item)
      if (frame === 120) {
        expect(visual.x).toBeCloseTo(120)
        expect(visual.y).toBeCloseTo(-110)
      } else if (frame === 122) {
        expect(visual.x).toBeCloseTo(220)
        expect(visual.y).toBeCloseTo(90)
      } else {
        expect(item.runtime.motion?.status).toBe('gap')
        expect(visual).toEqual(item.baseRenderConfig.visual)
      }
      expect(visual).toMatchObject({ width: 120, height: 60, rotation: 15 })
      expect(getResolvedRenderConfig(item).visual).toMatchObject({ x: 20, y: 40 })
    }
  })

  it('uses the source instance selected by ID and adds the origin after animated and live position changes', async () => {
    const { item, source, media, track, render } = fixture()
    const other = { ...source, id: 'other' }
    source.runtime.renderConfig = {
      visual: { ...source.baseRenderConfig.visual, x: 88 },
      audio: { volume: 1, isMuted: false },
    }
    item.runtime.renderConfig = { visual: { ...item.baseRenderConfig.visual, y: 10 } }
    await waitTrackingIndex(media, track)
    other.baseRenderConfig = { visual: { ...source.baseRenderConfig.visual, x: -400 } }
    other.runtime = { isInitialized: true }
    try {
      setVisualPositionOverlay(item, { x: 5 })
      setVisualPositionOverlay(source, { y: 70 })
      render(120, [item, other, source])
      expect(getCanvasVisual(item)).toMatchObject({ x: 93, y: 80 })
      render(120, [item, other, source])
      expect(getCanvasVisual(item)).toMatchObject({ x: 93, y: 80 })
      // 离屏渲染在克隆片段上重新计算动画；预览拖动保持进行中。
      const targetCopy = cloneTimelineItem(item)
      const sourceCopy = cloneTimelineItem(source)
      targetCopy.runtime.renderConfig = structuredClone(item.runtime.renderConfig)
      sourceCopy.runtime.renderConfig = structuredClone(source.runtime.renderConfig)
      const exact = await prepareMotionFollow(
        orderedMotionClips([targetCopy, sourceCopy], () => true),
        () => media,
      )
      media.runtime.trackingCache!.clear()
      track.dataHash = 'changed'
      exact!(120)
      expect(load).toHaveBeenCalledOnce()
      expect(getCanvasVisual(targetCopy)).toMatchObject({ x: 108, y: 60 })
      expect(getCanvasVisual(item)).toMatchObject({ x: 93, y: 80 })
    } finally {
      clearVisualPositionOverlay(item)
      clearVisualPositionOverlay(source)
    }
  })

  it('projects from the current canvas position at every level, once per shared source', async () => {
    const { item, source, media, track, render } = fixture()
    const parent = cloneTimelineItem(source, { id: 'parent' })
    parent.baseRenderConfig.visual.x = 300
    parent.baseRenderConfig.visual.y = 200
    parent.timeRange.clipStartTime += 1
    parent.timeRange.clipEndTime += 1
    source.motionFollow = {
      positionSmoothing: 60,
      sizeSmoothing: 70,
      followSize: false,
      enabled: true,
      source: { clipId: parent.id, subjectTrackId: track.id },
    }
    const sibling = cloneTimelineItem(item, { id: 'sibling' })
    const clips = [item, sibling, source, parent]
    const boxAt = vi.fn((frame: number) => (frame === us(123) ? undefined : center()))
    load.mockResolvedValue(stubIndex(boxAt))
    await waitTrackingIndex(media, track)

    render(120, clips)
    expect(boxAt.mock.calls).toEqual([[us(121)], [us(120)], [us(120)]])
    expect(getCanvasVisual(source)).toMatchObject({ x: 400, y: 250 })
    expect(getCanvasVisual(item)).toMatchObject({ x: 420, y: 290, rotation: 15 })
    expect(getCanvasVisual(sibling)).toEqual(getCanvasVisual(item))

    // 上游缺帧时，中间片段仍有自己的位置和有效轨迹。
    render(121, [...clips].reverse())
    expect(source.runtime.motion?.status).toBe('gap')
    expect(getCanvasVisual(item)).toMatchObject({ x: 120, y: 90 })
    render(120, clips)
    expect(getCanvasVisual(item)).toMatchObject({ x: 420, y: 290 })
    source.motionFollow.enabled = false
    render(120, clips)
    expect(getCanvasVisual(item)).toMatchObject({ x: 120, y: 90 })
    source.motionFollow.enabled = true

    const exact = await prepareMotionFollow(
      orderedMotionClips(clips, (clip) => clip === item),
      () => media,
    )
    exact!(120)
    expect(getCanvasVisual(item)).toMatchObject({ x: 420, y: 290 })
    exact!(121)
    expect(getCanvasVisual(item)).toMatchObject({ x: 120, y: 90 })
    expect(load).toHaveBeenCalledOnce()
  })

  it('requires hidden upstream tracks for exact output and rejects cycles even through paused links', async () => {
    const { item, source, media } = fixture()
    const parent = cloneTimelineItem(source, { id: 'parent' })
    source.motionFollow = {
      positionSmoothing: 60,
      sizeSmoothing: 70,
      followSize: false,
      enabled: true,
      source: { clipId: parent.id, subjectTrackId: 'deleted' },
    }
    const clips = [item, source, parent]
    const getClip = (id: string) => clips.find((clip) => clip.id === id)
    const exact = async () =>
      prepareMotionFollow(
        orderedMotionClips(clips, (clip) => clip === item),
        () => media,
      )
    await expect(exact()).rejects.toThrow('跟踪轨迹不存在')
    source.motionFollow.enabled = false
    expect(wouldCreateMotionCycle(parent.id, item.id, getClip)).toBe(true)
    expect(wouldCreateMotionCycle(source.id, source.id, getClip)).toBe(true)
    expect(wouldCreateMotionCycle(item.id, source.id, getClip)).toBe(false)
    expect(wouldCreateMotionCycle('another', source.id, getClip)).toBe(false)
    await expect(exact()).resolves.toBeTypeOf('function')
    source.motionFollow.enabled = true
    parent.motionFollow = {
      positionSmoothing: 60,
      sizeSmoothing: 70,
      followSize: false,
      enabled: true,
      source: { clipId: source.id, subjectTrackId: 'runner' },
    }
    await expect(exact()).rejects.toThrow('循环引用')
  })

  it('loads only on demand and shares a single pending read across followers, seeks and exact reads', async () => {
    const { item, media, source, track, render } = fixture()
    render(119)
    render(180)
    render(124) // Frame 128 in the source, outside the track.
    expect(media.runtime.trackingCache).toBeUndefined()
    render(120)
    expect(item.runtime.motion?.status).toBe('loadingTrack')
    expect(item.runtime.motion?.origin).toBeUndefined()
    const copy = { ...item, id: 'copy', runtime: { isInitialized: true } }
    applyMotionFollowToConfig(orderedMotionBindings([copy, source]), 121, () => media)
    render(122)
    await waitTrackingIndex(media, track)
    expect(load).toHaveBeenCalledOnce()
    render(120)
    expect(getCanvasVisual(item)).toMatchObject({ x: 120, y: 90 })
    render(121)
    render(120)
    expect(load).toHaveBeenCalledOnce()
    render(180)
    expect(item.runtime.motion?.status).toBe('gap')
    expect(item.runtime.motion?.origin).toBeUndefined()
  })

  it('waits for the pending preview read and hidden source dimensions before exact output', async () => {
    const { item, media, source, render, track } = fixture()
    let finishRead!: (index: Awaited<ReturnType<typeof readSubjectTrackIndex>>) => void
    load.mockReturnValueOnce(
      new Promise((resolve) => {
        finishRead = resolve
      }),
    )
    render(120)
    expect(item.runtime.motion?.status).toBe('loadingTrack')
    let finishVideo!: () => void
    const video = media.runtime.bunny!.bunnyMedia!
    const ready = new Promise<void>((resolve) => {
      finishVideo = resolve
    })
    Object.assign(video, { width: 0, height: 0, ready })
    const output = vi.fn()
    const pending = prepareMotionFollow(
      orderedMotionClips([item, source], (clip) => clip === item),
      () => media,
    ).then((apply) => {
      apply!(120)
      output(getCanvasVisual(item))
    })
    finishRead(stubIndex())
    await waitTrackingIndex(media, track)
    expect(output).not.toHaveBeenCalled()
    Object.assign(video, { width: 100, height: 200 })
    finishVideo()
    await pending
    expect(load).toHaveBeenCalledOnce()
    expect(output).toHaveBeenCalledWith(expect.objectContaining({ x: 120, y: 90 }))
  })

  it('rejects exact output on an unreadable track instead of substituting a gap', async () => {
    const { item, media, source, render } = fixture()
    load.mockRejectedValueOnce(new Error('checksum'))
    render(120)
    await expect(
      prepareMotionFollow(
        orderedMotionClips([item, source], () => true),
        () => media,
      ),
    ).rejects.toThrow('无法读取跟踪轨迹')
    render(120)
    expect(item.runtime.motion?.status).toBe('unavailable')
    expect(load).toHaveBeenCalledOnce()
  })

  it('ignores late versions and never rebinds by track name', async () => {
    const { item, media, track, render } = fixture()
    let finish!: (value: Awaited<ReturnType<typeof readSubjectTrackIndex>>) => void
    load.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    render(120)
    const old = waitTrackingIndex(media, track)
    media.metadata!.subjectTracks = [{ ...track, dataHash: 'v2' }]
    const current = media.metadata!.subjectTracks[0]
    render(120)
    await waitTrackingIndex(media, current)
    finish(stubIndex(() => [0, 0, 10, 10]))
    await old
    render(120)
    expect(getCanvasVisual(item)).toMatchObject({ x: 120, y: 90 })
    current.id = 'replacement'
    render(120)
    expect(item.runtime.motion?.status).toBe('missingTrack')
    item.motionFollow!.enabled = false
    render(120)
    expect(item.runtime.motion).toBeUndefined()
    expect(item.motionFollow!.source!.subjectTrackId).toBe('runner')
  })

  it('keeps failures stable until retry and evicts only idle cache entries', async () => {
    const { media, track } = fixture()
    const other = { ...track, dataHash: 'other' }
    load.mockRejectedValueOnce(new Error('io'))
    await expect(waitTrackingIndex(media, track)).rejects.toThrow()
    expect(peekTrackingBox(media, track, us(120))).toBe('unavailable')
    expect(load).toHaveBeenCalledOnce()
    await waitTrackingIndex(media, other)
    retryFailedTracks(media)
    expect(peekTrackingBox(media, other, us(120))).toEqual(center())
    expect(peekTrackingBox(media, track, us(120))).toBe('loadingTrack')
    await waitTrackingIndex(media, track)
    expect(load).toHaveBeenCalledTimes(3)
    const cache = media.runtime.trackingCache!
    cache.get(track.dataHash)!.lastUsed -= 61_000
    releaseIdleTracks([media])
    expect([...cache.keys()]).toEqual(['other'])
    expect(peekTrackingBox(media, track, us(120))).toBe('loadingTrack')
    await waitTrackingIndex(media, track)
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('keeps the original ID when the source is split and resumes only when it returns', async () => {
    const { item, source, media, track, render } = fixture()
    await waitTrackingIndex(media, track)
    const parts = [
      { ...source, id: 'left', timeRange: { ...source.timeRange, timelineEndTime: 120 } },
      { ...source, id: 'right', timeRange: { ...source.timeRange, timelineStartTime: 120 } },
    ]
    const original = [item, source]
    const split = [item, ...parts]
    for (const clips of [original, split, original, split]) {
      render(120, clips)
      expect(item.motionFollow!.source!.clipId).toBe('source')
      if (clips === split) {
        expect(item.runtime.motion?.status).toBe('missingSource')
        expect(getCanvasVisual(item)).toEqual(item.baseRenderConfig.visual)
      } else {
        expect(item.runtime.motion?.status).toBeUndefined()
        expect(getCanvasVisual(item)).toMatchObject({ x: 120, y: 90 })
      }
    }
    await expect(
      prepareMotionFollow(
        orderedMotionClips(split, () => true),
        () => media,
      ),
    ).rejects.toThrow('找不到跟踪来源')
  })

  it('reads the current media of the referenced clip for preview and exact output', async () => {
    const { item, source, media, render, track } = fixture()
    await waitTrackingIndex(media, track)
    render(120)
    expect(item.runtime.motion?.origin).toBeDefined()
    source.mediaItemId = 'replacement'
    const replacement = {
      ...media,
      id: 'replacement',
      metadata: { ...media.metadata, subjectTracks: [] },
    }
    const getMedia = (id: string) => (id === replacement.id ? replacement : media)
    applyMotionFollowToConfig(orderedMotionBindings([item, source]), 120, getMedia)
    expect(item.runtime.motion?.status).toBe('missingTrack')
    expect(item.runtime.motion?.origin).toBeUndefined()
    await expect(
      prepareMotionFollow(
        orderedMotionClips([item, source], () => true),
        getMedia,
      ),
    ).rejects.toThrow('跟踪轨迹不存在')
  })

  it('validates persisted IDs without requiring that the referenced source still exists', () => {
    const { item } = fixture()
    expect(validMotionFollow(undefined, item.id)).toBe(true)
    expect(validMotionFollow({ enabled: true }, item.id)).toBe(false)
    for (const bad of [
      { sizeSmoothing: undefined },
      { positionSmoothing: 101 },
      { sizeReferenceUs: -1 },
      { followSize: undefined },
    ]) {
      expect(validMotionFollow({ ...item.motionFollow!, ...bad }, item.id)).toBe(false)
    }
    expect(
      validMotionFollow(
        { ...item.motionFollow!, enabled: true, source: { clipId: 'source' } },
        item.id,
      ),
    ).toBe(true)
    expect(validMotionFollow(item.motionFollow, item.id)).toBe(true)
    for (const clipId of [item.id, '', null, undefined]) {
      Object.assign(item.motionFollow!.source!, { clipId })
      expect(validMotionFollow(item.motionFollow, item.id)).toBe(false)
    }
  })
})

describe('size following and smoothing snapshots', () => {
  async function setup() {
    const f = fixture()
    const frames: Record<number, TrackFrame> = {}
    for (let i = 120; i < 129; i++) {
      const w = i === 124 ? 30 : 20
      frames[i] = { box: [50 - w / 2 + (i === 124 ? 8 : 0), 100 - w / 2, w, w], score: 1 }
    }
    const { blob, stats } = encodeTrack(frames, times)
    const index = indexTrackData(await blob.arrayBuffer(), stats)
    load.mockResolvedValue(index)
    Object.assign(f.track, stats)
    await waitTrackingIndex(f.media, f.track)
    return { ...f, index, clips: orderedMotionBindings([f.item, f.source]) }
  }

  it('selects reachable references at 2x, repairs deletions and locks the scale across seeks and edits', async () => {
    const { item, source, media, render, index, clips } = await setup()
    const follow = item.motionFollow!
    Object.assign(follow, {
      positionSmoothing: 0,
      sizeSmoothing: 0,
      followSize: true,
      sizeReferenceUs: 999,
    })
    expect(sizeReference(item, source, index, undefined, 122)).toBe(us(124))
    expect(sizeReference(item, source, index, undefined, 119)).toBe(us(120))
    const sparse = encodeTrack(
      {
        121: { box: center(), score: 1 },
        126: { box: center(), score: 1 },
      },
      times,
    )
    expect(
      sizeReference(item, source, indexTrackData(await sparse.blob.arrayBuffer(), sparse.stats)),
    ).toBe(us(126))
    refreshSizeReferences(clips, () => media)
    expect(follow.sizeReferenceUs).toBe(us(120))
    const split = cloneTimelineItem(item, {
      timeRange: { ...item.timeRange, timelineStartTime: 122 },
    })
    expect(sizeReference(split, source, index, split.motionFollow!.sizeReferenceUs)).toBe(us(120))
    split.motionFollow!.sizeSmoothing = 55
    expect(follow.sizeSmoothing).toBe(0)
    const apply = await prepareMotionFollow(clips, () => media)
    for (const frame of [122, 120, 125, 122]) {
      render(frame)
      const visual = getCanvasVisual(item)
      expect(visual.width).toBe(frame === 122 ? 180 : 120)
      expect(visual.height).toBe(frame === 122 ? 90 : 60)
      if (frame === 125) expect(item.runtime.motion?.scale).toBe(1)
      apply!(frame)
      expect(getCanvasVisual(item)).toEqual(visual)
    }
    follow.followSize = false
    follow.sizeSmoothing = 70
    render(122)
    expect(getCanvasVisual(item)).toMatchObject({ width: 120, height: 60 })
    apply!(122)
    expect(getCanvasVisual(item)).toMatchObject({ width: 180, height: 90 })
    expect(runSmoothing).not.toHaveBeenCalled()
  })

  it('bypasses holes and zero strengths, shares one job and pins separate strengths before completion', async () => {
    const { item, render, media, track, index, clips } = await setup()
    const pending = Promise.withResolvers<Float32Array>()
    vi.mocked(runSmoothing).mockReturnValueOnce(pending.promise)
    const follow = item.motionFollow!
    follow.positionSmoothing = 0
    render(122)
    const raw = getCanvasVisual(item)
    expect(peekTrackSample(media, track, 888, { positionSmoothing: 60, sizeSmoothing: 70 })).toBe(
      'gap',
    )
    expect(runSmoothing).not.toHaveBeenCalled()
    follow.positionSmoothing = 100
    render(122)
    expect(item.runtime.motion?.status).toBe('smoothing')
    expect(getCanvasVisual(item)).toEqual(raw)
    const exact = prepareMotionFollow(clips, () => media)
    const half = waitTrackSampler(media, track, { positionSmoothing: 50, sizeSmoothing: 0 })
    follow.positionSmoothing = 0
    pending.resolve(smoothTrack(index.copySamples()))
    const apply = await exact
    apply!(122)
    const full = getCanvasVisual(item)
    expect(full.y).not.toBeCloseTo(raw.y)
    expect((await half).sampleAt(us(124))![0]).toBeCloseTo(35 + (8 + (90 - full.y) / 8) / 2, 4)
    Object.assign(follow, {
      positionSmoothing: 100,
      followSize: true,
      sizeReferenceUs: us(120),
      sizeSmoothing: 100,
    })
    render(122)
    expect(getCanvasVisual(item).y).toBeCloseTo(full.y, 5)
    expect(getCanvasVisual(item).width).toBeLessThan(180)
    expect(runSmoothing).toHaveBeenCalledOnce()
    expect(index.sampleAt(us(124))).toEqual([43, 85, 30, 30])
  })

  it('keeps stale worker results out of the new hash and requires retry before exact output', async () => {
    const { media, track, index, render, item, clips } = await setup()
    const old = Promise.withResolvers<Float32Array>()
    vi.mocked(runSmoothing).mockReturnValueOnce(old.promise).mockRejectedValueOnce(Error('worker'))
    render(122)
    const pinned = waitTrackSampler(media, track, { positionSmoothing: 60, sizeSmoothing: 70 })
    track.dataHash = 'v2'
    await expect(prepareMotionFollow(clips, () => media)).rejects.toThrow('轨迹平滑失败')
    old.resolve(smoothTrack(index.copySamples()))
    await pinned
    render(122)
    expect(item.runtime.motion?.status).toBe('smoothingFailed')
    retryFailedTracks(media)
    await prepareMotionFollow(clips, () => media)
    render(122)
    expect(item.runtime.motion?.status).toBeUndefined()
    expect(load).toHaveBeenCalledTimes(2)
    expect(runSmoothing).toHaveBeenCalledTimes(3)
  })

  it('writes handle deltas back to local dimensions without scaling position offsets', () => {
    const session = createTransformScaleSession(
      {
        handleType: 'edge',
        handlePosition: 'right',
        clientX: 0,
        clientY: 0,
        isProportional: false,
      },
      { x: 20, y: 40, width: 120, height: 60, rotation: 0, motionScale: 2 },
    )
    const size = { width: 500, height: 500 }
    expect(
      getScalePreviewGeometry(
        session,
        { clientX: 10, clientY: 0 } as MouseEvent,
        { zoom: 1, offsetX: 0, offsetY: 0 },
        size,
        size,
      ),
    ).toEqual({ width: 130, height: 60, x: 30, y: 40 })
  })
})

it('projects consecutive 60 fps samples at half speed identically in preview and export', async () => {
  const { item, source, media, track, render } = fixture()
  source.timeRange = {
    timelineStartTime: 120,
    timelineEndTime: 180,
    clipStartTime: 60,
    clipEndTime: 90,
  }
  const pts = Float64Array.from({ length: 124 }, (_, i) => Math.round((i * 1e6) / 60))
  const { blob, stats } = encodeTrack(
    {
      120: { box: [45, 90, 10, 20], score: 1 },
      121: { box: [46, 90, 10, 20], score: 1 },
      122: { box: [47, 90, 10, 20], score: 1 },
    },
    pts,
  )
  Object.assign(track, stats)
  item.motionFollow!.positionSmoothing = 0
  load.mockResolvedValue(indexTrackData(await blob.arrayBuffer(), stats))
  const apply = await prepareMotionFollow(orderedMotionBindings([item, source]), () => media)
  for (const i of [0, 1, 2]) {
    render(120 + i)
    expect(getCanvasVisual(item).y).toBeCloseTo(90 - 8 * i)
    apply!(120 + i)
    expect(getCanvasVisual(item).y).toBeCloseTo(90 - 8 * i)
  }
})

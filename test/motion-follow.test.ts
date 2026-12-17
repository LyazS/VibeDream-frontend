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
  wouldCreateMotionCycle,
} from '@/core/tracking/motionFollow'
import {
  peekTrackingBox,
  releaseIdleTracks,
  retryFailedTracks,
  waitTrackingIndex,
} from '@/core/tracking/trackCache'
import { readSubjectTrackIndex } from '@/core/tracking/storage'
import { encodeTrack, indexTrackData } from '@/core/tracking/binary'
import type { Box, TrackFrame } from '@/core/tracking/track'
import {
  clearVisualPositionOverlay,
  setVisualPositionOverlay,
} from '@/core/property-system/render-state'

vi.mock('@/core/tracking/storage', () => ({ readSubjectTrackIndex: vi.fn() }))
const load = vi.mocked(readSubjectTrackIndex)
const center = () => [45, 90, 10, 20] as Box

beforeEach(() => {
  load.mockReset().mockResolvedValue({ intervals: [], needsReview: () => false, boxAt: center })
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
      enabled: true,
      source: { clipId: 'source', subjectTrackId: 'runner' },
    },
  } as Clip<'image'>
  const media = {
    id: 'movie',
    runtime: { bunny: { bunnyMedia: { width: 100, height: 200, clockwiseRotation: 90 } } },
    metadata: {
      subjectTracks: [{ id: 'runner', name: 'Runner', dataHash: 'v1', start: 120, end: 125 }],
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
    const { blob, stats } = encodeTrack({
      120: sample,
      121: sample,
      124: { ...sample, box: [45, 40, 10, 20] },
    })
    const index = indexTrackData(await blob.arrayBuffer(), stats, stats)
    expect(index.frames).toEqual({})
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
    source.motionFollow = { enabled: true, source: { clipId: parent.id, subjectTrackId: track.id } }
    const sibling = cloneTimelineItem(item, { id: 'sibling' })
    const clips = [item, sibling, source, parent]
    const boxAt = vi.fn((frame: number) => (frame === 123 ? undefined : center()))
    load.mockResolvedValue({ intervals: [], needsReview: () => false, boxAt })
    await waitTrackingIndex(media, track)

    render(120, clips)
    expect(boxAt.mock.calls).toEqual([[121], [120], [120]])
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
    parent.motionFollow = { enabled: true, source: { clipId: source.id, subjectTrackId: 'runner' } }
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
    finishRead({ intervals: [], needsReview: () => false, boxAt: center })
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
    finish({ intervals: [], needsReview: () => false, boxAt: () => [0, 0, 10, 10] })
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
    expect(peekTrackingBox(media, track, 120)).toBe('unavailable')
    expect(load).toHaveBeenCalledOnce()
    await waitTrackingIndex(media, other)
    retryFailedTracks(media)
    expect(peekTrackingBox(media, other, 120)).toEqual(center())
    expect(peekTrackingBox(media, track, 120)).toBe('loadingTrack')
    await waitTrackingIndex(media, track)
    expect(load).toHaveBeenCalledTimes(3)
    const cache = media.runtime.trackingCache!
    cache.get(track.dataHash)!.lastUsed -= 61_000
    releaseIdleTracks([media])
    expect([...cache.keys()]).toEqual(['other'])
    expect(peekTrackingBox(media, track, 120)).toBe('loadingTrack')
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
    expect(validMotionFollow({ enabled: true }, item.id)).toBe(true)
    expect(validMotionFollow({ enabled: true, source: { clipId: 'source' } }, item.id)).toBe(true)
    expect(validMotionFollow(item.motionFollow, item.id)).toBe(true)
    for (const clipId of [item.id, '', null, undefined]) {
      Object.assign(item.motionFollow!.source!, { clipId })
      expect(validMotionFollow(item.motionFollow, item.id)).toBe(false)
    }
  })
})

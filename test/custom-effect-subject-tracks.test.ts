import { describe, expect, it, vi } from 'vitest'
import { createGroupKeyframe, ensureTrack } from '@/core/animation/engine'
import {
  createCustomEffectTimelineItem,
  createCustomEffectDuplicate,
} from '@/core/custom-effects/timelineItem'
import {
  prepareEffectSubjectTracks,
  resolveEffectSubjectTracks,
  MAX_SUBJECT_TRACK_QUERIES,
} from '@/core/custom-effects/subjectTracks'
import {
  getCustomEffectParamDefaults,
  normalizeSubjectTrackBinding,
  validateCustomEffectConfig,
} from '@/core/custom-effects/config'
import { computeCustomEffectTiming } from '@/core/custom-effects/timing'
import type { UnifiedMediaItemData as Media } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData as Clip } from '@/core/timelineitem/model/timelineItem'
import type { Box } from '@/core/tracking/track'
import { orderedMotionClips, prepareMotionFollow } from '@/core/tracking/motionFollow'
import { waitTrackingIndex, trackIntersectsClip } from '@/core/tracking/trackCache'
import { readSubjectTrackIndex } from '@/core/tracking/storage'
import { applyAnimationToConfig } from '@/core/utils/animationInterpolation'

vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: vi.fn() }))
vi.mock('@/core/tracking/storage', () => ({ readSubjectTrackIndex: vi.fn() }))
const load = vi.mocked(readSubjectTrackIndex)
const size = { canvasWidth: 1920, canvasHeight: 1080, outputWidth: 960, outputHeight: 540 }
const target = { clipId: 'a', subjectTrackId: 'runner' }
const unassigned = { assigned: false, active: false }
const gap = { assigned: true, active: false }

function fixture() {
  const clip = {
    id: 'a',
    mediaType: 'video',
    mediaItemId: 'video',
    timelineStatus: 'ready',
    timeRange: { timelineStartTime: 90, timelineEndTime: 180, clipStartTime: 60, clipEndTime: 240 },
    baseRenderConfig: { visual: { x: 480, y: 270, width: 800, height: 300, rotation: 90 } },
    runtime: {},
  } as Clip<'video'>
  const media = {
    id: 'video',
    runtime: {
      bunny: {
        bunnyMedia: { width: 100, height: 200, clockwiseRotation: 90, ready: Promise.resolve() },
      },
    },
    metadata: {
      subjectTracks: [{ id: 'runner', name: 'Runner', dataHash: 'v1', start: 60, end: 240 }],
    },
  } as Media
  const track = media.metadata!.subjectTracks![0]
  const boxAt = vi.fn((frame: number): Box | undefined =>
    frame === 152 ? undefined : [40, 80, 20, 40],
  )
  load.mockReset().mockResolvedValue({
    boxAt,
    needsReview: () => false,
    intervals: [
      { start: 60, end: 152 },
      { start: 153, end: 240 },
    ],
  })
  const effect = createCustomEffectTimelineItem({
    effectDirectoryId: 'pkg',
    trackId: 'fx',
    startFrame: 135,
    durationFrames: 1,
    effectParams: { target },
  })
  effect.runtime.subjectTrackParamKeys = ['target', 'empty']
  const clips = [clip]
  const getMedia = () => media
  const sample = (frame: number) =>
    resolveEffectSubjectTracks(
      effect,
      frame,
      (id) => clips.find((c) => c.id === id),
      getMedia,
      size,
    )!
  const pin = () => prepareEffectSubjectTracks([effect], clips, getMedia)
  return { clip, media, track, boxAt, effect, clips, getMedia, sample, pin }
}

describe('effect subject tracks', () => {
  it('validates declarations, stores only reference fields and isolates duplicates', () => {
    const config = (target: unknown) =>
      validateCustomEffectConfig({
        schemaVersion: 2,
        entry: 'main.lua',
        files: ['main.lua'],
        params: { target },
      })
    expect(getCustomEffectParamDefaults(config({ type: 'subjectTrack' }).params)).toBeUndefined()
    for (const value of ['', null, target])
      expect(() => config({ type: 'subjectTrack', default: value })).toThrow('default')
    for (const value of [
      '',
      {},
      null,
      { clipId: ' ' },
      { clipId: 'a', subjectTrackId: '' },
      { ...target, dataHash: 'v1' },
    ])
      expect(normalizeSubjectTrackBinding(value)).toBeUndefined()
    expect(normalizeSubjectTrackBinding({ clipId: ' a ' })).toEqual({ clipId: 'a' })
    const { effect } = fixture()
    const copy = createCustomEffectDuplicate(effect)
    expect(copy.effectParams).toEqual(effect.effectParams)
    expect(copy.effectParams!.target).not.toBe(effect.effectParams!.target)
    expect(copy.runtime.subjectTrackParamKeys).toBeUndefined()
  })

  it('uses absolute frames, upright UV and output pixels through trims, seeking and gaps', async () => {
    const { sample, boxAt, track, media, effect } = fixture()
    expect(sample(135).current).toEqual({ target: gap, empty: unassigned })
    await waitTrackingIndex(media, track)
    expect(await trackIntersectsClip(media, track, { start: 152, end: 153 })).toBe(false)
    for (const [start, end] of [
      [90, 180],
      [90, 270],
      [120, 270],
      [135, 136],
    ]) {
      effect.timeRange = { timelineStartTime: start, timelineEndTime: end }
      const timing = computeCustomEffectTiming(effect.timeRange, 135, 30)
      const frame = sample(timing.timelineFrame)
      expect(frame.current.target).toEqual({
        assigned: true,
        active: true,
        u: 0.75,
        v: 0.75,
        width: 80,
        height: 30,
        rotation: 90,
      })
      expect(boxAt).toHaveBeenLastCalledWith(150)
      expect(frame.sampleAt('target', 136)).toEqual(gap)
      expect(frame.sampleAt('target', 180)).toEqual(gap)
      expect(frame.sampleAt('target', 89)).toEqual(gap)
      expect(frame.sampleAt('target', 134)).toMatchObject({ active: true })
    }
  })

  it('resolves historical and future animation along a hidden follow chain without changing the current frame', async () => {
    const { clip, clips, effect, getMedia, pin, sample } = fixture()
    const parent = {
      ...clip,
      id: 'b',
      runtime: {},
      timeRange: { ...clip.timeRange, clipStartTime: 61, clipEndTime: 151 },
    }
    clips.push(parent)
    clip.motionFollow = { enabled: true, source: { clipId: 'b', subjectTrackId: 'runner' } }
    for (const [item, factor] of [
      [clip, 1],
      [parent, 2],
    ] as const) {
      const keys = ensureTrack(item, 'visual.position').keyframes
      for (const frame of [90, 180]) {
        const key = createGroupKeyframe(item, frame, 'visual.position')
        key.value = { x: (frame - 90) * factor, y: 0 }
        keys.push(key)
      }
      applyAnimationToConfig(item, 135)
    }
    const sources = await pin()
    const follow = await prepareMotionFollow(
      orderedMotionClips(clips, (c) => sources.has(c.id)),
      getMedia,
    )
    follow!(135)
    const original = JSON.stringify(clips)
    const render = sample(135)
    expect(render.current.target).toMatchObject({ u: 0.5 + 135 / 1920 })
    expect(render.sampleAt('target', 100)).toMatchObject({ u: 0.5 + 30 / 1920 })
    expect(render.sampleAt('target', 160)).toMatchObject({ u: 0.5 + 210 / 1920 })
    expect(JSON.stringify(clips)).toBe(original)
    expect(effect.timeRange.timelineStartTime).toBe(135)
  })

  it('pins sparse indexes and dimensions, distinguishes invalid references from partial input', async () => {
    const { sample, pin, media, effect, clip } = fixture()
    effect.effectParams!.empty = { clipId: 'missing' }
    await pin()
    delete media.runtime.trackingCache
    media.metadata!.subjectTracks = []
    media.runtime.bunny = undefined
    expect(sample(135).current.target).toMatchObject({ active: true, width: 80 })
    expect(sample(136).current.target).toEqual(gap)
    effect.runtime.pinnedSubjectTracks = undefined
    expect(sample(135).current.target).toEqual(unassigned)
    await expect(pin()).rejects.toThrow('效果 ' + effect.id + ' 参数 target')
    clip.id = 'replacement'
    await expect(pin()).rejects.toThrow('跟踪来源无效')
    effect.runtime.subjectTrackParamKeys = []
    expect(sample(135)).toBeUndefined()
  })

  it('distinguishes read errors from gaps and reports the failing parameter', async () => {
    const { sample, pin, effect } = fixture()
    load.mockRejectedValueOnce(new Error('missing file'))
    expect(sample(135).current.target).toEqual(gap)
    await expect(pin()).rejects.toThrow('效果 ' + effect.id + ' 参数 target：无法读取跟踪轨迹')
    expect(sample(135).current.target).toEqual(gap)
  })

  it('caches by key and frame with one shared budget per render', async () => {
    const { sample, pin, boxAt } = fixture()
    await pin()
    const frame = sample(135)
    for (let i = 0; i < 400; i++) frame.sampleAt('target', 134)
    expect(boxAt).toHaveBeenCalledTimes(2)
    expect(() => frame.sampleAt('target', 0.1)).toThrow('整数')
    for (let i = 1; i < MAX_SUBJECT_TRACK_QUERIES; i++) frame.sampleAt('empty', -i)
    expect(() => frame.sampleAt('target', 136)).toThrow('256')
    expect(frame.sampleAt('target', 135)).toEqual(frame.current.target)
    expect(sample(135).sampleAt('target', 136)).toEqual(gap)
  })

  it('keeps two clips of one asset independent, including off-canvas rotation and an upstream gap', async () => {
    const { clip, clips, effect, sample, pin, getMedia } = fixture()
    const other = {
      ...clip,
      id: 'second',
      runtime: {},
      timeRange: { ...clip.timeRange, clipStartTime: 62, clipEndTime: 242 },
      baseRenderConfig: {
        ...clip.baseRenderConfig,
        visual: { ...clip.baseRenderConfig.visual, x: 1100 },
      },
    }
    clips.push(other)
    const ref = { ...target, clipId: other.id }
    effect.runtime.subjectTrackParamKeys = ['target', 'second']
    effect.effectParams!.second = ref
    clip.motionFollow = { enabled: true, source: ref }
    await pin()
    const apply = await prepareMotionFollow(
      orderedMotionClips(clips, () => true),
      getMedia,
    )
    apply!(135)
    const render = sample(135)
    expect(render.current.second).toEqual(gap)
    expect(render.current.target).toMatchObject({ u: 0.75, v: 0.75 })
    expect(render.sampleAt('target', 134)).toMatchObject({ u: 0.5 + 1580 / 1920 })
    expect(render.sampleAt('second', 134)).toMatchObject({ u: 0.5 + 1100 / 1920 })
  })

  it('projects a noncentral upright box clockwise without a second orientation flip', async () => {
    const { boxAt, pin, sample } = fixture()
    boxAt.mockReturnValue([65, 80, 20, 40])
    await pin()
    const projected = sample(135).current.target
    expect(projected).toMatchObject({
      u: 0.75,
      v: 0.5 + 70 / 1080,
      width: 80,
      height: 30,
      rotation: 90,
    })
  })
})

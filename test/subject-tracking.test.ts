import { times, spanUs, us } from './helpers/tracking'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Tensor } from 'onnxruntime-web/webgpu'
import { readFrames } from '@/core/tracking/reader'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { intersects, clipTime, sourceSpan, timelineToSourceUs } from '@/core/tracking/time'
import { SubjectTracker } from '@/core/tracking/tracker'
import { runTracking, type RunOptions } from '@/core/tracking/run'
import {
  checkTarget,
  trackExtent,
  editRange,
  motionPath,
  validateSubjectTracks,
  summarize,
  trackingRanges,
  type Frames,
  type SubjectTrack,
  type TrackFrame,
} from '@/core/tracking/track'
import { smoothTrack, mixBox } from '@/core/tracking/smoothing'
import { encodeTrack, indexTrackData, readTrackData } from '@/core/tracking/binary'
import { readSubjectTrack, writeSubjectTrack } from '@/core/tracking/storage'
import { fileSystemService as fs } from '@/core/managers/filesystem/fileSystemService'
import { timelineFrameToSourceFrame } from '@/core/utils/timelineMarkerUtils'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'

const timeRange = {
  timelineStartTime: 100,
  timelineEndTime: 220,
  clipStartTime: 60,
  clipEndTime: 300,
}
const source = {
  width: 1080,
  height: 1920,
  rotation: 90,
}
const track: SubjectTrack = {
  id: 'a',
  name: 'A',
  ...spanUs(60, 61),
  count: 1,
  reviewCount: 0,
  dataHash: 'a'.repeat(64),
}
function frame(x: number, confirmed = false): TrackFrame {
  return { box: [x, 4, 8, 6], score: 0.9, confirmed }
}
function setup(overrides: Partial<RunOptions> = {}) {
  const visited: number[] = []
  const result: Frames = {}
  const initialize = vi.fn()
  const options: RunOptions = {
    pivot: 120,
    span: sourceSpan(times, clipTime(timeRange)),
    seed: frame(1, true),
    signal: new AbortController().signal,
    async *read(start, last) {
      for (let i = start; ; i += last > start ? 1 : -1) {
        yield { index: i, image: {} as ImageData }
        if (i === last) break
      }
    },
    createTracker: vi.fn(async () => ({ initialize, track: async () => frame(10) })),
    progress: (index, _, value) => {
      result[index] = value
      visited.push(index)
    },
    onFrame: vi.fn(),
    ...overrides,
  }
  return { visited, initialize, options, result }
}

const files = vi.hoisted(() => new Map<string, Blob>())
vi.mock('@/core/managers/filesystem/fileSystemService', async () => {
  const { PathResolver } = await import('@/core/filesystem/core/PathResolver')
  return {
    fileSystemService: {
      paths: new PathResolver(),
      createDirectory: vi.fn(),
      fileExists: async (path: string) => files.has(path),
      readFileAsBlob: vi.fn(async (path: string) => {
        const blob = files.get(path)
        if (!blob) throw new Error('Missing binary')
        return blob
      }),
      writeFile: vi.fn(async (path: string, blob: Blob) => {
        files.set(path, blob)
      }),
    },
  }
})
const context = { projectId: 'p1', workspaceKey: 'workspace', assertActive: vi.fn() }

describe('binary subject tracks', () => {
  beforeEach(() => {
    files.clear()
    vi.clearAllMocks()
  })

  it('round-trips sparse absolute frames, keeping confirmations and rounded review scores', async () => {
    const { blob, stats } = encodeTrack(
      {
        82: { ...frame(12), score: 0.5 - 1e-10 },
        60: { ...frame(1.123456789, true), score: 0.1 },
        61: { ...frame(2), score: 0.2 },
        81: frame(11),
      },
      times,
    )
    expect(blob.size).toBe(16 + 12 * 2 + 29 * 4)
    expect(stats).toEqual({ ...spanUs(60, 83), count: 4, reviewCount: 1 })
    const bytes = await blob.arrayBuffer()
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('LCTR')
    const { frames } = readTrackData(bytes, stats, times)
    expect(Object.keys(frames)).toEqual(['60', '61', '81', '82'])
    expect(frames[60].box[0]).toBe(Math.fround(1.123456789))
    expect(summarize(frames, { start: 60, end: 83 })).toMatchObject({ anchors: [60], checks: [61] })
    expect(readTrackData(bytes, stats, spanUs(62, 82))).toEqual({
      intervals: [spanUs(60, 62), spanUs(81, 83)],
      frames: {},
      stats: { ...spanUs(81, 82), count: 1, reviewCount: 0 },
    })
    expect(readTrackData(bytes, stats, spanUs(62, 81)).stats.count).toBe(0)
  })

  it('rejects malformed headers, runs, samples, flags, and mismatched metadata before editing', async () => {
    const { blob, stats } = encodeTrack({ 4: frame(20), 7: frame(0) }, times)
    const bytes = await blob.arrayBuffer()
    const corrupt = [
      (v: DataView) => v.setUint8(0, 0),
      (v: DataView) => v.setUint16(4, 1, true),
      (v: DataView) => v.setUint16(6, 24, true),
      (v: DataView) => v.setUint32(8, 0xffffffff, true),
      (v: DataView) => v.setUint32(12, 0xffffffff, true),
      (v: DataView) => v.setUint32(16, 0, true),
      (v: DataView) => v.setFloat64(20, us(7), true),
      (v: DataView) => v.setFloat64(40, NaN, true),
      (v: DataView) => v.setFloat32(64, 0, true),
      (v: DataView) => v.setUint8(v.byteLength - 1, 2),
    ]
    for (const modify of corrupt) {
      const copy = bytes.slice(0)
      modify(new DataView(copy))
      expect(() => readTrackData(copy, stats, times)).toThrow()
    }
    expect(() => readTrackData(bytes.slice(0, -1), stats, times)).toThrow()
    expect(() => readTrackData(bytes, { ...stats, reviewCount: 1 }, times)).toThrow()
    expect(() => encodeTrack({}, times)).toThrow()
    expect(() => encodeTrack({ 0: frame(Number.MAX_VALUE) }, times)).toThrow()
    expect(() => fs.paths.getTrackingDataPath('p1', 'm', '../assets')).toThrow()
    expect(() => fs.paths.getTrackingDataPath('p1', '../assets', track.dataHash)).toThrow()
    expect(() => fs.paths.getTrackingDataPath('../other', 'm', track.dataHash)).toThrow()
    for (const bad of [{ frames: {} }, { dataHash: 'x' }, { count: 0 }, { reviewCount: -1 }]) {
      expect(() => validateSubjectTracks([{ ...track, ...bad }])).toThrow()
    }
  })

  it.each([1800, 108000])(
    'stores %i samples in one run and keeps the timeline small',
    async (count) => {
      const frames: Frames = {}
      for (let i = 0; i < count; i++) frames[i] = frame(0)
      const descriptor = await writeSubjectTrack(context, 'm', { ...track, frames }, times)
      expect(descriptor).toMatchObject({ ...spanUs(0, count), count })
      expect(JSON.stringify(descriptor)).not.toContain('frames')
      expect(JSON.stringify(descriptor).length).toBeLessThan(400)
      expect(files.get(`projects/p1/tracking/m-${descriptor.dataHash}.bin`)?.size).toBe(
        28 + 29 * count,
      )
    },
  )

  it('reuses valid files, detects missing and corrupt payloads and verifies repairs', async () => {
    const draft = { ...track, frames: { 60: frame(10, true) } }
    const saved = await writeSubjectTrack(context, 'm', draft, times)
    const path = fs.paths.getTrackingDataPath('p1', 'm', saved.dataHash)
    const duplicate = await writeSubjectTrack(
      context,
      'm',
      { ...draft, id: 'copy', name: 'Copy' },
      times,
    )
    expect(duplicate.dataHash).toBe(saved.dataHash)
    expect(fs.writeFile).toHaveBeenCalledTimes(1)
    const changed = await writeSubjectTrack(
      context,
      'm',
      {
        ...draft,
        id: 'copy',
        frames: { 60: frame(20) },
      },
      times,
    )
    expect(changed.dataHash).not.toBe(saved.dataHash)
    expect((await readSubjectTrack(context, 'm', saved, times)).frames[60].box[0]).toBe(10)
    files.delete(path)
    await expect(readSubjectTrack(context, 'm', saved, times)).rejects.toThrow('Missing')
    files.set(path, new Blob([new Uint8Array(57)]))
    await expect(readSubjectTrack(context, 'm', saved, times)).rejects.toThrow('checksum')
    vi.mocked(fs.writeFile).mockResolvedValueOnce(undefined)
    await expect(writeSubjectTrack(context, 'm', draft, times)).rejects.toThrow('verification')
    await expect(writeSubjectTrack(context, 'm', draft, times)).resolves.toEqual(saved)
    context.assertActive.mockImplementationOnce(() => {
      throw new Error('stale project')
    })
    await expect(readSubjectTrack(context, 'm', saved, times)).rejects.toThrow('stale')
  })

  it('uses one file for 600 frames, including the first frame of the right clip', async () => {
    const frames: Frames = {}
    for (let i = 599; i >= 0; i--) frames[i] = frame(i, i === 240)
    const original = await writeSubjectTrack(context, 'm', { ...track, frames }, times)
    for (const span of [
      { start: 0, end: 240 },
      { start: 240, end: 600 },
    ]) {
      const data = await readSubjectTrack(context, 'm', original, spanUs(span.start, span.end))
      expect(data.stats).toMatchObject({
        ...spanUs(span.start, span.end),
        count: span.end - span.start,
      })
      expect(data.frames).toEqual({})
    }
    expect(files.size).toBe(1)
    expect((await readSubjectTrack(context, 'm', original, times)).frames[240].confirmed).toBe(true)
  })

  it('filters sparse intersections and limits the review count to the clip', async () => {
    const frames: Frames = {}
    for (let i = 60; i < 150; i++) if (i < 100 || i >= 120) frames[i] = frame(i)
    frames[70].score = 0.1
    const saved = await writeSubjectTrack(context, 'm', { ...track, frames }, times)
    for (const [start, end, count] of [
      [80, 130, 30],
      [100, 120, 0],
      [120, 121, 1],
      [150, 180, 0],
    ]) {
      const span = spanUs(start, end)
      const { stats, intervals } = await readSubjectTrack(context, 'm', saved, span)
      expect(stats).toMatchObject({ count, reviewCount: 0 })
      expect(intervals.some((run) => intersects(run, span))).toBe(Boolean(count))
    }
  })
})

describe('clip subject tracking', () => {
  it.each([
    { modelId: 'tgtrack-s224', template: 112, search: 224, interval: 70, score: 0.81 },
    { modelId: 'tgtrack-b384', template: 192, search: 384, interval: 40, score: 0.76 },
  ])(
    'uses the export dimensions and refresh schedule for $modelId',
    async ({ modelId, template, search, interval, score }) => {
      const data = new Uint8ClampedArray(64 * 64 * 4)
      const image = { width: 64, height: 64, data } as ImageData
      const samples: number[] = []
      const tracker = new SubjectTracker({
        modelId,
        executionProvider: 'wasm',
        inputNames: ['templates', 'search'],
        outputNames: ['box', 'score'],
        release: async () => {},
        async run(feeds) {
          const templates = feeds.templates as Tensor
          const pixels = templates.data as Float32Array
          if (!samples.length) {
            expect(templates.dims).toEqual([1, 5, 6, template, template])
            expect((feeds.search as Tensor).dims).toEqual([1, 6, search, search])
          }
          expect(pixels[0]).toBeCloseTo(-0.485 / 0.229)
          const last = 4 * 6 * template ** 2
          expect(pixels[last]).toBe(pixels[last + 3 * template ** 2])
          samples.push(pixels[last])
          return {
            box: new Tensor('float32', [0.5, 0.5, 0.25, 0.25], [1, 4]),
            score: new Tensor('float32', [score], [1, 1]),
          }
        },
      })
      tracker.initialize(image, [24, 24, 16, 16])
      data.fill(255)
      for (let i = 0; i <= interval; i++) await tracker.track(image)
      expect(samples.slice(0, interval)).toEqual(Array(interval).fill(samples[0]))
      expect(samples[interval]).toBeCloseTo((1 - 0.485) / 0.229)
    },
  )

  it('releases every reverse-decoded frame when the consumer stops mid-batch', async () => {
    const closes: ReturnType<typeof vi.fn>[] = []
    const dispose = vi.fn()
    const runtime = {
      ...source,
      videoSamplesFunc: () =>
        async function* () {
          try {
            for (let i = 60; i <= 63; i++) {
              const close = vi.fn()
              closes.push(close)
              yield { timestamp: times[i] / 1e6, toVideoFrame: () => ({ close }), close: vi.fn() }
            }
          } finally {
            dispose()
          }
        },
    } as unknown as BunnyMedia
    const received: number[] = []
    for await (const { index } of readFrames(
      runtime,
      times,
      63,
      60,
      new AbortController().signal,
    )) {
      received.push(index)
      if (index === 62) break
    }
    expect(received).toEqual([63, 62])
    expect(closes).toHaveLength(4)
    for (const close of closes) expect(close).toHaveBeenCalledTimes(1)
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it.each([60, 120, 299])('keeps 240 exact source positions starting at %i', async (pivot) => {
    const { visited, options, result } = setup({ pivot })
    const clip = { timeRange } as UnifiedTimelineItemData
    expect(timelineFrameToSourceFrame(clip, 130)).toBe(120)
    expect(timelineFrameToSourceFrame(clip, 220)).toBeUndefined()
    await runTracking(options)
    expect(visited).toHaveLength(240)
    expect(new Set(visited).size).toBe(240)
    expect(Object.keys(result).map(Number)).toEqual(Array.from({ length: 240 }, (_, i) => i + 60))
    expect(options.createTracker).toHaveBeenCalledTimes(pivot === 120 ? 2 : 1)
    expect(summarize(result, options.span).anchors).toEqual([pivot])
  })
  it('starts both sweeps at 150 and protects confirmations at 100 and 200 even across gaps', async () => {
    const clip = { start: 1, end: 301 }
    const before = {
      1: frame(1, true),
      100: frame(2, true),
      150: frame(3, true),
      200: frame(4, true),
    }
    const ranges = trackingRanges(clip, 150, summarize(before, clip).anchors)
    expect(ranges).toEqual({
      backward: { start: 101, end: 151 },
      forward: { start: 150, end: 200 },
      both: { start: 101, end: 200 },
    })
    const { options, visited, initialize, result } = setup({ pivot: 150, span: ranges.both })
    await runTracking(options)
    expect(visited).toEqual([
      ...Array.from({ length: 50 }, (_, i) => 150 + i),
      ...Array.from({ length: 49 }, (_, i) => 149 - i),
    ])
    expect(options.createTracker).toHaveBeenCalledTimes(2)
    expect(initialize.mock.calls.map(([, box]) => box)).toEqual([
      options.seed.box,
      options.seed.box,
    ])
    expect(result[150]).toBe(options.seed)
    expect(result[100]).toBeUndefined()
    expect(result[200]).toBeUndefined()
  })
  it('replaces wrong boxes and fills the untracked tail in the same forward sweep', async () => {
    const clip = { start: 1, end: 301 }
    const frames = { 1: frame(1, true), 100: frame(2), 120: frame(3) }
    const { forward } = trackingRanges(clip, 100, summarize(frames, clip).anchors)
    const { options, visited, result } = setup({ pivot: 100, span: forward })
    await runTracking(options)
    expect(visited).toHaveLength(201)
    expect(result[100].confirmed).toBe(true)
    expect(result[120].box).not.toEqual(frames[120].box)
    expect(visited.at(-1)).toBe(300)
  })
  it('tracks back to the trimmed start without turning an automatic seed into a confirmation', async () => {
    const { backward } = trackingRanges(sourceSpan(times, clipTime(timeRange)), 120, [200])
    const { options, visited, result } = setup({ span: backward, seed: frame(5) })
    await runTracking(options)
    expect(visited[0]).toBe(120)
    expect(visited.at(-1)).toBe(60)
    expect(result[120]).toBe(options.seed)
    expect(summarize(result, backward).anchors).toEqual([])
  })
  it('confirms only the pivot between adjacent anchors without loading a tracker', async () => {
    const { both } = trackingRanges(sourceSpan(times, clipTime(timeRange)), 120, [119, 121])
    const { options, result, visited } = setup({ span: both })
    await runTracking(options)
    expect(visited).toEqual([120])
    expect(options.createTracker).not.toHaveBeenCalled()
    expect(result[120]).toBe(options.seed)
  })
  it('rejects late frames, incomplete streams and failures without mutating the original', async () => {
    const before = { 120: frame(5, true) }
    const controller = new AbortController()
    const { options, visited } = setup({
      seed: before[120],
      signal: controller.signal,
      createTracker: async () => ({
        initialize: vi.fn(),
        track: async () => {
          controller.abort()
          return frame(20)
        },
      }),
    })
    await expect(runTracking(options)).rejects.toMatchObject({ name: 'AbortError' })
    expect(visited).toEqual([120])
    const next = setup({ seed: before[120] })
    await expect(
      runTracking({
        ...next.options,
        read: async function* () {
          yield { index: 120, image: {} as ImageData }
        },
      }),
    ).rejects.toThrow('Incomplete')
    await expect(
      runTracking({
        ...next.options,
        createTracker: async () => {
          throw Error('offline')
        },
      }),
    ).rejects.toThrow('offline')
    expect(before).toEqual({ 120: frame(5, true) })
  })
  it('navigates between flagged ranges in both directions and wraps at either end', () => {
    const low = { ...frame(10), score: 0.2 }
    const span = { start: 60, end: 80 }
    const summary = summarize({ 62: low, 63: low, 70: low, 76: low }, span)
    expect(checkTarget(summary, 63, 'previous')).toBe(76)
    expect(checkTarget(summary, 63, 'next')).toBe(70)
    expect(checkTarget(summary, 70, 'previous')).toBe(62)
    expect(checkTarget(summary, 76, 'next')).toBe(62)
    expect(checkTarget(summary, 75, 'previous')).toBe(70)
    expect(checkTarget(summary, 75, 'next')).toBe(76)
    expect(checkTarget(summarize({}, span), 65, 'previous')).toBeUndefined()
  })
  it('breaks the motion path across untracked frames and only flags low-confidence results', () => {
    const frames = { 2: frame(0), 5: frame(9), 6: { ...frame(10), score: 0.2 } }
    expect(motionPath(frames, { start: 2, end: 6 })).toBe('M4 7M13 7')
    expect(summarize(frames, { start: 2, end: 7 })).toMatchObject({ count: 3, checks: [6] })
    expect(summarize(frames, { start: 2, end: 6 }).status).toBe('partial')
    expect(summarize(frames, { start: 5, end: 6 }).status).toBe('done')
  })
  it('expands each side independently while retaining real confirmations', () => {
    const frames: Frames = {}
    for (let i = 0; i < 300; i++) frames[i] = frame(i)
    const clip = { start: 100, end: 200 }
    const extent = trackExtent(frames, clip)
    expect(extent).toEqual({ start: 0, end: 300, before: 100, after: 100 })
    for (const before of [false, true])
      for (const after of [false, true]) {
        const range = editRange(clip, extent, before, after)
        const { anchors } = summarize(frames, range, extent)
        expect(anchors).toEqual([...(before ? [] : [100]), ...(after ? [] : [199])])
        expect(trackingRanges(range, 149, anchors).both).toEqual({
          start: before ? 0 : 101,
          end: after ? 300 : 199,
        })
      }
    expect(frames[100].confirmed).toBe(false)
    frames[99].confirmed = frames[199].confirmed = true
    const { anchors } = summarize(frames, extent, extent)
    expect(trackingRanges(extent, 149, anchors).both).toEqual({ start: 100, end: 199 })
    expect(summarize(frames, clip, extent).temporary).toEqual(new Set([100]))
  })
  it('protects only existing boxes, including coincident single-frame edges', () => {
    const clip = { start: 5, end: 6 }
    const frames: Frames = { 0: frame(0), 20: frame(1) }
    const extent = trackExtent(frames, clip)
    expect(extent).toMatchObject({ before: 1, after: 1 })
    expect(summarize(frames, clip, extent).anchors).toEqual([])
    frames[5] = { ...frame(5), score: 0.1 }
    expect(summarize(frames, clip, extent).anchors).toEqual([5])
    expect(summarize(frames, clip).checks).toEqual([5])
    frames[5] = frame(5, true)
    expect(summarize(frames, clip, extent).temporary.size).toBe(0)
    expect(summarize(frames, extent).anchors).toEqual([5])
  })
  it('requires unique IDs and rejects embedded runtime data', () => {
    expect(() => validateSubjectTracks([track])).not.toThrow()
    expect(() => validateSubjectTracks([track, track])).toThrow()
    expect(() => validateSubjectTracks([{ ...track, source }])).toThrow()
  })
})

describe('adaptive Kalman and RTS track smoothing', () => {
  async function solve(frames: Frames) {
    const { blob, stats } = encodeTrack(frames, times)
    const index = indexTrackData(await blob.arrayBuffer(), stats)
    const candidates = smoothTrack(index.copySamples())
    const boxAt = (i: number, positionSmoothing = 100, sizeSmoothing = 100) => {
      const raw = index.sampleAt(us(i))
      return (
        raw &&
        mixBox(raw, candidates, index.sampleIndex(us(i))!.i, { positionSmoothing, sizeSmoothing })
      )
    }
    return { index, candidates, boxAt }
  }
  async function axis(offset: (t: number) => number, score = 1, confirmed = false) {
    const frames: Frames = {}
    for (let i = 0; i < 41; i++)
      frames[i] = {
        box: [450 + offset(i - 20), 450, 100, 100],
        score: i === 20 ? score : 1,
        confirmed: i === 20 && confirmed,
      }
    const result = await solve(frames)
    return (t: number, strength = 100) => result.boxAt(t + 20, strength, 0)![0] - 450
  }

  it('matches the independent double-precision reference sequences', async () => {
    const jitter = await axis((t) => [0, 2, -2, 1, -1, 2, -2, 1, -1, 0][(t + 20) % 10])
    const rms = Math.sqrt(
      Array.from({ length: 20 }, (_, i) => jitter(i - 10) ** 2).reduce((a, b) => a + b) / 20,
    )
    expect(rms).toBeCloseTo(0.026, 2)
    expect((await axis((t) => 8 * t))(0)).toBeCloseTo(0, 2)
    const stop = await axis((t) => 8 * Math.min(t, 0))
    expect(stop(0)).toBeCloseTo(-0.995, 2)
    expect(Math.max(...Array.from({ length: 20 }, (_, i) => stop(i + 1)))).toBeCloseTo(0.265, 2)
    const bounce = await axis((t) => -8 * Math.abs(t))
    expect(bounce(0)).toBeCloseTo(-1.823, 2)
    expect(bounce(1)).toBeCloseTo(-7.304, 2)
    const bump = (t: number) => (t ? 0 : 5)
    expect((await axis(bump))(0)).toBeCloseTo(1.522, 2)
    expect((await axis(bump, 0.1))(0)).toBeCloseTo(0.869, 2)
    const spike = (t: number) => (t ? 0 : 40)
    const filtered = await axis(spike, 0.1)
    expect(filtered(0)).toBe(0)
    expect(filtered(0, 60)).toBe(16)
    expect(filtered(0, 0)).toBe(40)
    expect((await axis(spike, 0.1, true))(0)).toBe(40)
  })

  it('keeps sparse offsets, shared hard endpoints, short runs and original review flags intact', async () => {
    const frames: Frames = { 2: frame(1), 10: frame(2), 11: frame(3), 100000: frame(4) }
    for (let i = 40; i < 52; i++) frames[i] = frame(i % 2, [40, 44, 45, 51].includes(i))
    const { index, candidates, boxAt } = await solve(frames)
    expect(index).not.toHaveProperty('frames')
    expect(candidates.length).toBe(Object.keys(frames).length * 4)
    for (const i of [2, 11, 45, 40, 100000, 10, 44, 51, 40]) expect(boxAt(i)).toEqual(frames[i].box)
    expect(boxAt(12)).toBeUndefined()
    frames[42].box[0] += 1
    expect((await solve(frames)).boxAt(46)).toEqual(boxAt(46))
    expect(index.sampleAt(us(42))).toEqual(frame(0).box)
  })

  it('skips a size spike independently and respects jumps and consecutive low scores', async () => {
    const frames: Frames = {}
    for (let i = 0; i < 21; i++) frames[i] = { box: [450, 450, 100, 100], score: 1 }
    frames[10] = { box: [403, 400, 200, 200], score: 0.1 }
    const { boxAt, index } = await solve(frames)
    expect(index.needsReview(us(10))).toBe(true)
    expect(boxAt(10)![2]).toBeCloseTo(100, 3)
    expect(boxAt(10)![0]).toBeGreaterThan(450)
    expect(boxAt(10, 0, 50)![2]).toBeCloseTo(Math.sqrt(20000), 3)
    expect(boxAt(10, 0, 0)).toEqual(frames[10].box)
    frames[11].score = 0.1
    expect((await solve(frames)).boxAt(10)).toEqual(frames[10].box)
    frames[10] = { box: [600, 450, 100, 100], score: 1 }
    expect((await solve(frames)).boxAt(10)).toEqual(frames[10].box)
    frames[11].score = 1
    frames[10] = { box: [492, 449, 100, 102], score: 0.1 }
    const corrected = (await solve(frames)).boxAt(10)!
    expect(corrected[0]).toBeCloseTo(450, 3)
    expect(corrected[3]).toBeGreaterThan(100)
  })

  it('clamps only enabled components, handles tiny boxes and drops an entire overflowing segment', async () => {
    const values = new Float32Array([1, 99, Math.log(200), Math.log(200)])
    const bounds = { width: 100, height: 100 }
    expect(
      mixBox([0, 0, 10, 10], values, 0, { positionSmoothing: 0, sizeSmoothing: 70 }, bounds),
    ).toEqual([0, 0, 10, 10])
    expect(
      mixBox([0, 0, 10, 10], values, 0, { positionSmoothing: 100, sizeSmoothing: 0 }, bounds),
    ).toEqual([0, 90, 10, 10])
    expect(
      mixBox([0, 0, 10, 10], values, 0, { positionSmoothing: 60, sizeSmoothing: 100 }, bounds),
    ).toEqual([0, 0, 100, 100])
    const tiny: TrackFrame = { box: [0, 0, 1e-30, 1e-30], score: 1 }
    expect((await solve({ 0: tiny, 1: tiny, 2: tiny })).boxAt(1)![2]).toBeGreaterThan(0)
    const huge: TrackFrame = { box: [0, 3e38, 10, 3e38], score: 1 }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { candidates, boxAt, index } = await solve({ 0: huge, 1: huge, 2: huge })
      expect(candidates.every(Number.isNaN)).toBe(true)
      expect(boxAt(1)).toEqual(index.sampleAt(us(1)))
      expect(warn).toHaveBeenCalledOnce()
    } finally {
      warn.mockRestore()
    }
  })
})

describe('presentation timestamps', () => {
  it('interpolates geometry within runs and holds the last box only until its display end', async () => {
    const pts = new Float64Array([0, 40000, 100000, 120000, 180000, 220000])
    const frames: Frames = {
      0: frame(0, true),
      1: { box: [40, 10, 20, 30], score: 0.1 },
      2: { box: [160, 20, 40, 60], score: 1 },
      4: frame(300, true),
    }
    const { blob, stats } = encodeTrack(frames, pts)
    const index = indexTrackData(await blob.arrayBuffer(), stats)
    expect(index.sampleAt(70000)).toEqual([100, 15, 30, 45])
    expect(index.sampleAt(40000)).toEqual(frames[1].box)
    expect(index.sampleAt(119999)).toEqual(frames[2].box)
    expect(index.sampleAt(120000)).toBeUndefined()
    expect(index.sampleAt(179999)).toBeUndefined()
    expect(index.sampleAt(219999)).toEqual(frames[4].box)
    expect(index.sampleAt(220000)).toBeUndefined()
    expect(index.needsReview(70000)).toBe(true)
    expect(index.needsReview(100000)).toBe(false)
    const partial = { startUs: 70000, endUs: 100000 }
    expect(sourceSpan(pts, partial)).toEqual({ start: 1, end: 2 })
    expect(index.read(partial).stats).toEqual({ ...partial, count: 1, reviewCount: 1 })
    expect(index.read(pts).frames[4].confirmed).toBe(true)
    expect(() => index.read(new Float64Array([0, 40001, 100000, 120000, 180000, 220000]))).toThrow()
    const corrupt = await blob.arrayBuffer()
    new DataView(corrupt).setFloat64(16 + 2 * 12 + 8, 0, true)
    expect(() => indexTrackData(corrupt, stats)).toThrow()
  })

  it('keeps subframes at half speed and the original PTS origin', () => {
    const clip = {
      timeRange: { timelineStartTime: 10, timelineEndTime: 70, clipStartTime: 60, clipEndTime: 90 },
    }
    expect([9, 10, 11, 12, 70].map((i) => timelineToSourceUs(clip, i))).toEqual([
      undefined,
      2000000,
      2016667,
      2033333,
      undefined,
    ])
    const pts = new Float64Array([250000, 290000, 350000, 370000])
    expect(sourceSpan(pts, { startUs: 0, endUs: 350000 })).toEqual({ start: 0, end: 2 })
    expect(() => sourceSpan(pts, { startUs: 0, endUs: 250000 })).toThrow()
  })

  it('smooths constant velocity at irregular PTS with fixed endpoints', async () => {
    const pts = new Float64Array([0, 20000, 90000, 110000, 200000, 230000])
    const frames: Frames = {}
    for (let i = 0; i < 5; i++)
      frames[i] = { box: [pts[i] / 10000, 0, 100, 100], score: 1, confirmed: i === 0 || i === 4 }
    const { blob, stats } = encodeTrack(frames, pts)
    const index = indexTrackData(await blob.arrayBuffer(), stats)
    const candidates = smoothTrack(index.copySamples())
    const adjust = (raw: TrackFrame['box'], i: number) =>
      mixBox(raw, candidates, i, { positionSmoothing: 100, sizeSmoothing: 100 })
    expect(index.sampleAt(0, adjust)).toEqual(frames[0].box)
    expect(index.sampleAt(200000, adjust)).toEqual(frames[4].box)
    for (const t of [20000, 55000, 90000, 110000])
      expect(index.sampleAt(t, adjust)![0]).toBeCloseTo(t / 10000, 1)
  })
})

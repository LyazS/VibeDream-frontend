import { describe, expect, it, vi } from 'vitest'
import { Tensor } from 'onnxruntime-web/webgpu'
import { readFrames } from '@/core/agent/ptc/ai/tracking/reader'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { SubjectTracker } from '@/core/agent/ptc/ai/tracking/tracker'
import { runTracking, type RunOptions } from '@/core/agent/ptc/ai/tracking/run'
import type { TrackFrame } from '@/core/agent/ptc/ai/tracking/track'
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
function frame(x: number): TrackFrame {
  return { box: [x, 4, 8, 6], score: 0.9 }
}
function setup(overrides: Partial<RunOptions<number>> = {}, scores: Record<number, number> = {}) {
  const visited: number[] = []
  const initialize = vi.fn()
  const track = vi.fn(async (index: number) => ({ ...frame(10), score: scores[index] ?? 0.9 }))
  const options: RunOptions<number> = {
    pivot: 120,
    span: { start: timeRange.clipStartTime, end: timeRange.clipEndTime },
    seed: frame(1),
    signal: new AbortController().signal,
    async *read(start, last) {
      for (let i = start; ; i += last > start ? 1 : -1) {
        yield { index: i, image: i }
        if (i === last) break
      }
    },
    createTracker: vi.fn(async () => ({ initialize, track })),
    progress: (index) => visited.push(index),
    ...overrides,
  }
  return { visited, initialize, track, options }
}

describe('source video subject tracking', () => {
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
    const media = {
      ...source,
      clockwiseRotation: source.rotation,
      videoSamplesAtTimestamps: () =>
        async function* (timestamps: number[]) {
          try {
            for (let i = 0; i < timestamps.length; i++) {
              const close = vi.fn()
              closes.push(close)
              yield { toVideoFrame: () => ({ close }), close: vi.fn() }
            }
          } finally {
            dispose()
          }
        },
    } as unknown as BunnyMedia
    const received: number[] = []
    for await (const { index } of readFrames(media, source, 63, 60, new AbortController().signal)) {
      received.push(index)
      if (index === 62) break
    }
    expect(received).toEqual([63, 62])
    expect(closes).toHaveLength(4)
    for (const close of closes) expect(close).toHaveBeenCalledTimes(1)
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it.each([60, 120, 299])('keeps 240 exact source positions starting at %i', async (pivot) => {
    const { visited, options } = setup({ pivot })
    const clip = { timeRange } as UnifiedTimelineItemData
    expect(timelineFrameToSourceFrame(clip, 130)).toBe(120)
    expect(timelineFrameToSourceFrame(clip, 220)).toBeUndefined()
    const rows = await runTracking(options)
    expect(visited).toHaveLength(240)
    expect(new Set(visited).size).toBe(240)
    expect(rows.map((row) => row.frame)).toEqual(Array.from({ length: 240 }, (_, i) => i + 60))
    expect(options.createTracker).toHaveBeenCalledTimes(pivot === 120 ? 2 : 1)
    expect(rows[pivot - timeRange.clipStartTime]).toEqual({ frame: pivot, ...options.seed })
  })
  it('starts both sweeps from the same seed, emitting it only once', async () => {
    const { options, visited, initialize } = setup({ span: { start: 118, end: 123 } })
    const rows = await runTracking(options)
    expect(rows.map((row) => row.frame)).toEqual([118, 119, 120, 121, 122])
    expect(visited).toEqual([120, 121, 122, 119, 118])
    expect(initialize.mock.calls.map(([, box]) => box)).toEqual([
      options.seed.box,
      options.seed.box,
    ])
  })
  it('stops each sweep after three consecutive low scores and keeps the boundary samples', async () => {
    // Reproduce the low-score runs on either side of the football seed.
    const { options, visited, track } = setup(
      { pivot: 96, span: { start: 1, end: 192 } },
      { 34: 0.062, 35: 0.19, 36: 0.29, 60: 0.34, 111: 0.34, 112: 0.34, 113: 0.28 },
    )
    const rows = await runTracking(options)
    expect(rows.map((r) => r.frame)).toEqual(Array.from({ length: 80 }, (_, i) => i + 34))
    expect(rows.slice(0, 3).map((r) => r.score)).toEqual([0.062, 0.19, 0.29])
    expect(rows.slice(-3).map((r) => r.score)).toEqual([0.34, 0.34, 0.28])
    expect(visited.slice(16, 20)).toEqual([112, 113, 95, 94])
    expect(track).toHaveBeenCalledTimes(79)
  })
  it('resets at the threshold and never carries a short dip into the other sweep', async () => {
    const { options, visited } = setup(
      { span: { start: 115, end: 123 }, stopBelow: 0.6 },
      { 122: 0.4, 121: 0.4, 119: 0.4, 118: 0.4, 117: 0.6, 116: 0.4, 115: 0.4 },
    )
    await runTracking(options)
    expect(visited).toEqual([120, 121, 122, 119, 118, 117, 116, 115])
  })
  it.each([
    { start: 120, end: 126, stopBelow: 0.6, frames: [120, 121, 122, 123] },
    { start: 115, end: 121, stopBelow: 0.6, frames: [117, 118, 119, 120] },
    {
      start: 115,
      end: 126,
      stopBelow: 0,
      frames: [115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125],
    },
  ])(
    'respects stopBelow=$stopBelow for [$start,$end)',
    async ({ start, end, stopBelow, frames }) => {
      const { options } = setup(
        { span: { start, end }, stopBelow },
        { 117: 0, 118: 0, 119: 0, 121: 0.4, 122: 0.4, 123: 0.4 },
      )
      expect((await runTracking(options)).map((row) => row.frame)).toEqual(frames)
    },
  )
  it('returns the pivot alone without loading a tracker for a single frame', async () => {
    const both = { start: 120, end: 121 }
    const { options, visited } = setup({ span: both })
    const rows = await runTracking(options)
    expect(visited).toEqual([120])
    expect(options.createTracker).not.toHaveBeenCalled()
    expect(rows).toEqual([{ frame: 120, ...options.seed }])
  })
  it('rejects late frames, incomplete streams and failures without mutating the original', async () => {
    const before = { 120: frame(5) }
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
          yield { index: 120, image: 120 }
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
    expect(before).toEqual({ 120: frame(5) })
  })
})

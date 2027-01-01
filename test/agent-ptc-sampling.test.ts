import { afterEach, expect, it, vi } from 'vitest'
import { readFrames } from '@/core/agent/ptc/ai/tracking/reader'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import type { VisionJob, Sample } from '@/core/agent/ptc/ai/mediapipe/protocol'

const source = { width: 16, height: 16, rotation: 0 }
function decoder(isWriterVideo = false) {
  const requested: number[][] = []
  const closeFrame = vi.fn(),
    closeSample = vi.fn(),
    dispose = vi.fn()
  const media = {
    ...source,
    clockwiseRotation: 0,
    isWriterVideo,
    ready: Promise.resolve(),
    dispose,
    videoSamplesAtTimestamps: () =>
      async function* (times: number[]) {
        requested.push(times)
        for (const timestamp of times) {
          yield {
            toVideoFrame: () => ({ timestamp, close: closeFrame }),
            close: closeSample,
          }
        }
      },
  } as unknown as BunnyMedia
  return { media, requested, closeFrame, closeSample, dispose }
}
afterEach(() => vi.unstubAllGlobals())

it('sends only 30 timestamps to the decoder for a 300-frame MediaPipe stream at step 10', async () => {
  const { media, requested, closeFrame, closeSample, dispose } = decoder()
  const task = { detectForVideo: vi.fn(() => ({ detections: [] })), close: vi.fn() }
  const serveStream = vi.fn<(run: (job: VisionJob) => AsyncGenerator<Sample>) => void>()
  vi.doMock('@/core/agent/ptc/ai/runtime/serve', () => ({ serveStream }))
  vi.doMock('@/core/mediabunny/bunny-media', () => ({
    BunnyMedia: class {
      constructor() {
        return media
      }
    },
  }))
  vi.doMock('@mediapipe/tasks-vision', () => ({ FaceDetector: { createFromOptions: () => task } }))
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return { drawImage() {} }
      }
    },
  )
  await import('@/core/agent/ptc/ai/mediapipe/mediapipe.worker')
  const execute = serveStream.mock.calls[0]![0]
  const blob = new Blob()
  const samples = execute({
    input: { file: new File([], 'video.webm'), source, range: { start: 0, stop: 300, step: 10 } },
    config: { name: 'ai.detectFaces', minScore: 0.5 },
    delegate: 'CPU',
    resources: { model: blob, wasm: blob, loader: blob },
  })
  const frames: number[] = []
  for await (const row of samples) frames.push(row.frame)
  const expected = Array.from({ length: 30 }, (_, i) => i * 10)
  expect(requested).toEqual([expected.map((i) => i / 30)])
  expect(frames).toEqual(expected)
  expect(task.detectForVideo.mock.calls).toHaveLength(30)
  expect(closeFrame).toHaveBeenCalledTimes(30)
  expect(closeSample).toHaveBeenCalledTimes(30)
  expect(task.close).toHaveBeenCalledOnce()
  expect(dispose).toHaveBeenCalledOnce()
})

it.each([
  { start: 2, last: 12, step: 4, expected: [2, 6, 10], batches: [3] },
  { start: 4, last: 7, step: undefined, expected: [4, 5, 6, 7], batches: [4] },
  { start: 4, last: 4, step: 10, expected: [4], batches: [1] },
  { start: 9, last: 11, step: 20, expected: [9], batches: [1] },
  {
    start: 3,
    last: 970,
    step: 4,
    expected: Array.from({ length: 242 }, (_, i) => 3 + i * 4),
    batches: [240, 2],
  },
  {
    start: 80,
    last: 1,
    step: 3,
    expected: Array.from({ length: 27 }, (_, i) => 80 - i * 3),
    batches: [12, 12, 3],
  },
  { start: 11, last: 2, step: 3, expected: [11, 8, 5, 2], batches: [4] },
])(
  'preserves sample identity, batch order and writer midpoints for $start through $last by $step',
  async ({ start, last, step, expected, batches }) => {
    const { media, requested, closeFrame, closeSample } = decoder(true)
    const outputs: number[] = []
    const times = expected.map((i) => (i + 0.5) / 30)
    for await (const { index, image } of readFrames(
      media,
      source,
      start,
      last,
      new AbortController().signal,
      step,
    )) {
      expect(image.timestamp).toBe(times[outputs.length])
      outputs.push(index)
    }
    expect(outputs).toEqual(expected)
    expect(requested.map((batch) => batch.length)).toEqual(batches)
    expect(requested.flatMap((batch) => (start > last ? [...batch].reverse() : batch))).toEqual(
      times,
    )
    expect(closeFrame).toHaveBeenCalledTimes(expected.length)
    expect(closeSample).toHaveBeenCalledTimes(expected.length)
  },
)

it.each([0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
  'rejects invalid step %s before decoding',
  async (step) => {
    const { media, requested } = decoder()
    await expect(
      readFrames(media, source, 1, 2, new AbortController().signal, step).next(),
    ).rejects.toThrow(RangeError)
    expect(requested).toEqual([])
  },
)

it('closes the borrowed frame and the rest of a reverse batch on abort without reading another batch', async () => {
  const { media, requested, closeFrame, closeSample } = decoder()
  const abort = new AbortController()
  const frames = readFrames(media, source, 90, 1, abort.signal, 3)
  await expect(frames.next()).resolves.toMatchObject({ value: { index: 90 } })
  abort.abort()
  await expect(frames.next()).rejects.toBe(abort.signal.reason)
  expect(requested).toHaveLength(1)
  expect(closeSample).toHaveBeenCalledTimes(12)
  expect(closeFrame).toHaveBeenCalledTimes(12)
})

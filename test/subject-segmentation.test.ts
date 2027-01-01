import { readFrames } from '@/core/agent/ptc/ai/tracking/reader'
import { describe, expect, it, vi } from 'vitest'
import { readLumaPlane, readMaskPlane } from '@/core/segmentation/frames'
import { anchorLogits, foregroundPoint } from '@/core/agent/ptc/ai/segmentation/correction'
import { MediaBunnyTimelineClipRuntime } from '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'

describe('subject mask anchors', () => {
  it('preserves a seed smaller than a memory cell without inventing one on an empty frame', () => {
    const alpha = new Uint8Array(64)
    expect(anchorLogits(alpha, 8, 8, 2).includes(1)).toBe(false)
    alpha[63] = 255
    expect([...anchorLogits(alpha, 8, 8, 2)]).toEqual([-1, -1, -1, 1])
  })

  it('derives foreground from anchor pixels', () => {
    const logits = anchorLogits(Uint8Array.of(0, 0, 255, 255, 0, 0, 255, 255), 4, 2, 2)
    expect([...logits]).toEqual([-1, 1, -1, 1])
    expect(foregroundPoint(logits, 2)).toEqual({ x: 0.75, y: 0.25, label: 1 })
    expect(foregroundPoint(new Float32Array(4).fill(-1), 2)).toBeUndefined()
  })
})
function fakeFrame(format: string, fullRange = false) {
  return {
    format,
    colorSpace: { fullRange },
    visibleRect: { x: 2, y: 2, width: 3, height: 2 },
    displayWidth: 3,
    displayHeight: 2,
    allocationSize: () => 16,
    copyTo: vi.fn(async (bytes: Uint8Array) => {
      bytes.set([0, 16, 235], 2)
      bytes.set([255, 42, 128], 7)
      return [{ offset: 2, stride: 5 }]
    }),
    close: vi.fn(),
  }
}
it.each(['I420', 'NV12'])(
  'extracts raw Y bytes using %s visible rectangle and stride',
  async (format) => {
    const frame = fakeFrame(format)
    const plane = await readMaskPlane(frame as unknown as VideoFrame)
    expect([...plane.alpha]).toEqual([0, 16, 235, 255, 42, 128])
    expect(frame.copyTo).toHaveBeenCalledWith(expect.any(Uint8Array), { rect: frame.visibleRect })
    const fullRange = fakeFrame(format, true) as unknown as VideoFrame
    expect(await readLumaPlane(fullRange)).toEqual(plane)
    await expect(readMaskPlane(fullRange)).rejects.toThrow('色彩范围')
  },
)

function createGrayRuntime(timestamp: number, frame = fakeFrame('I420')) {
  const sample = {
    timestamp,
    clone: () => ({ ...sample }),
    toVideoFrame: () => frame,
    close: vi.fn(),
  }
  const read = vi.fn(async (_time: number) => sample)
  const media = {
    ready: Promise.resolve(),
    durationN: 3n,
    isWriterVideo: true,
    gray8: true,
    clockwiseRotation: 0,
    videoSamplesAtTimestamps: () =>
      async function* (timestamps: Iterable<number>) {
        for (const time of timestamps) yield await read(time)
      },
    videoGetSample: () => read,
    audioBuffersFunc: () => null,
  }
  const runtime = new MediaBunnyTimelineClipRuntime('video', media as unknown as BunnyMedia, {
    timelineStartTime: 0,
    timelineEndTime: 3,
    clipStartTime: 0,
    clipEndTime: 3,
  })
  return { runtime, sample, read, media }
}

it('samples a stretched Gray8 clip at the source frame midpoint', async () => {
  const { runtime, read } = createGrayRuntime(0.067)
  runtime.setTimeRange({
    timelineStartTime: 0,
    timelineEndTime: 6,
    clipStartTime: 0,
    clipEndTime: 3,
  })
  const frame = await runtime.waitVisualFrame(5)
  expect(frame?.grayPlane?.alpha).toEqual(Uint8Array.of(0, 16, 235, 255, 42, 128))
  expect(read).toHaveBeenCalledWith(2.5 / 30)
  await runtime.dispose()
})

it('rejects stale samples for exact and batch reads, even if the requested frame exists', async () => {
  const { runtime, sample, read } = createGrayRuntime(0.033)
  await expect(runtime.waitVisualFrame(2)).rejects.toThrow('时间戳')
  await expect(runtime.iterateVisualFrames([2]).next()).rejects.toThrow('时间戳')
  expect(read.mock.calls).toEqual([[2.5 / 30], [2.5 / 30]])
  expect(sample.close).toHaveBeenCalledTimes(2)
  await runtime.dispose()
})

it('drops an aborted frame while copying Y without populating the exact cache', async () => {
  const frame = fakeFrame('NV12')
  const controller = new AbortController()
  frame.copyTo.mockImplementationOnce(async () => {
    controller.abort()
    return [{ offset: 0, stride: 3 }]
  })
  const { runtime, sample, read } = createGrayRuntime(0.067, frame)
  await expect(runtime.waitVisualFrame(2, { signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(sample.close).toHaveBeenCalledOnce()
  expect(frame.close).toHaveBeenCalledOnce()
  expect((await runtime.waitVisualFrame(2))?.grayPlane?.width).toBe(3)
  expect(read).toHaveBeenCalledTimes(2)
  await runtime.dispose()
})

it('closes the exact Gray8 sample and frame without waiting for a stalled copy', async () => {
  const controller = new AbortController()
  const frame = fakeFrame('NV12')
  const entered = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<never>()
  frame.copyTo.mockImplementationOnce(() => {
    entered.resolve()
    return gate.promise
  })
  const { runtime, sample } = createGrayRuntime(0.067, frame)
  try {
    const result = runtime.waitVisualFrame(2, { signal: controller.signal })
    await entered.promise
    controller.abort()
    await expect(result).rejects.toBe(controller.signal.reason)
    expect(frame.close).toHaveBeenCalledOnce()
    expect(sample.close).toHaveBeenCalledOnce()
  } finally {
    gate.reject(Error('late copy failure'))
    await runtime.dispose()
  }
  expect(frame.close).toHaveBeenCalledOnce()
  expect(sample.close).toHaveBeenCalledOnce()
})

it('closes a borrowed frame on early return without reporting cancellation as a cleanup error', async () => {
  const controller = new AbortController()
  const frame = fakeFrame('I420')
  const { runtime, sample, media } = createGrayRuntime(0.067, frame)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const rows = readFrames(
      { ...media, width: 3, height: 2 } as unknown as BunnyMedia,
      { width: 3, height: 2, rotation: 0 },
      2,
      2,
      controller.signal,
    )
    expect((await rows.next()).done).toBe(false)
    controller.abort()
    await rows.return()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(sample.close).toHaveBeenCalledOnce()
    expect(frame.close).toHaveBeenCalledOnce()
    expect(warn).not.toHaveBeenCalled()
  } finally {
    warn.mockRestore()
    await runtime.dispose()
  }
})

it('releases the current frame even while the native video iterator is still closing', async () => {
  const controller = new AbortController()
  const frame = fakeFrame('I420')
  const { runtime, sample, media } = createGrayRuntime(0.067, frame)
  const closed = vi.fn(),
    gate = Promise.withResolvers<void>()
  media.videoSamplesAtTimestamps = () =>
    async function* () {
      try {
        yield sample
      } finally {
        closed()
        await gate.promise
      }
    }
  const frames = runtime.iterateVisualFrames([2], { signal: controller.signal })
  try {
    expect((await frames.next()).done).toBe(false)
    controller.abort()
    await frames.return()
    expect(closed).toHaveBeenCalledOnce()
    expect(frame.close).toHaveBeenCalledOnce()
    expect(sample.close).toHaveBeenCalledOnce()
  } finally {
    gate.resolve()
    await runtime.dispose()
  }
})

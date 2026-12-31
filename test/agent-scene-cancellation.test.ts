import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { detectSceneCuts } from '@/core/utils/sceneDetection'
import { detectSceneTransNetV2 } from '@/core/utils/scene-detector-transnetv2'
import { detectSceneAdv } from '@/core/utils/scene-detector-adv'
import { readFrames } from '@/core/tracking/reader'

const { start, terminate, created } = vi.hoisted(() => ({
  start: vi.fn(),
  terminate: vi.fn(),
  created: vi.fn(),
}))
vi.mock('@/core/utils/transnetv2/transnetv2.worker.ts?worker', () => ({
  default: class {
    constructor() {
      created()
    }
    onmessage!: (event: { data: unknown }) => void
    terminate = terminate
    postMessage() {
      start(this.onmessage)
    }
  },
}))
const file = new File([], 'source.webm')
const media = { runtime: { bunny: { bunnyMedia: { getOriFile: () => file } } } }
const clip = { timeRange: { timelineStartTime: 0, timelineEndTime: 30 }, runtime: {} }
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('VideoFrame', class {})
})
afterEach(() => vi.unstubAllGlobals())
it('terminates silent scene detection and ignores late replies without fallback', async () => {
  const controller = new AbortController()
  const onFallback = vi.fn(),
    onModelProgress = vi.fn()
  const result = detectSceneCuts(clip as never, media as never, {
    signal: controller.signal,
    onFallback,
    onModelProgress,
  })
  const send = start.mock.calls[0]![0]
  controller.abort()
  await expect(result).rejects.toBe(controller.signal.reason)
  for (const type of ['progress', 'done', 'error']) send({ data: { type, boundaries: ['9'] } })
  expect(terminate).toHaveBeenCalledOnce()
  expect(onModelProgress).not.toHaveBeenCalled()
  expect(onFallback).not.toHaveBeenCalled()
  expect(start).toHaveBeenCalledOnce()
  const next = detectSceneTransNetV2(clip as never, file)
  start.mock.calls[1]![0]({ data: { type: 'done', boundaries: ['9'] } })
  await expect(next).resolves.toEqual([9n])
  expect(terminate).toHaveBeenCalledTimes(2)
})
it('starts neither detector after pre-cancellation', async () => {
  const signal = AbortSignal.abort()
  await expect(detectSceneTransNetV2(clip as never, file, { signal })).rejects.toBe(signal.reason)
  await expect(detectSceneAdv(clip as never, { signal })).rejects.toBe(signal.reason)
  expect(created).not.toHaveBeenCalled()
})
it('cancels a fast detector stalled in waitVisualFrame', async () => {
  const controller = new AbortController()
  const gate = Promise.withResolvers<null>()
  const dispose = vi.fn(async () => {})
  const waitVisualFrame = vi.fn(() => gate.promise)
  const runtime = { capabilities: { visual: true }, clone: () => ({ dispose, waitVisualFrame }) }
  try {
    const result = detectSceneAdv({ ...clip, runtime: { clipRuntime: runtime } } as never, {
      signal: controller.signal,
    })
    expect(waitVisualFrame).toHaveBeenCalledWith(0, { signal: controller.signal })
    controller.abort()
    await expect(result).rejects.toBe(controller.signal.reason)
    expect(dispose).toHaveBeenCalledOnce()
  } finally {
    gate.reject(Error('late frame'))
  }
})
it('releases a pending frame iterator even when next ignores its signal', async () => {
  const controller = new AbortController()
  const gate = Promise.withResolvers<never>()
  const iterator = { next: vi.fn(() => gate.promise), return: vi.fn(async () => ({ done: true })) }
  const dispose = vi.fn(async () => {})
  const runtime = { clone: () => ({ iterateVisualFrames: () => iterator, dispose }) }
  const frames = readFrames(
    runtime as never,
    { width: 100, height: 100, rotation: 0 },
    0,
    3,
    controller.signal,
  )
  try {
    const waiting = frames.next()
    expect(iterator.next).toHaveBeenCalledOnce()
    controller.abort()
    await expect(waiting).rejects.toBe(controller.signal.reason)
    await frames.return()
    expect(iterator.return).toHaveBeenCalledOnce()
    expect(dispose).toHaveBeenCalledOnce()
  } finally {
    gate.reject(Error('late sample'))
  }
})

it.each(['start', 'scan'])(
  'cancels the fallback peak %s and frees its shared canvas',
  async (phase) => {
    const ctrl = new AbortController()
    let frames = 0
    const close = vi.fn(),
      dispose = vi.fn()
    const canvas = {
      width: 1,
      height: 1,
      getContext: () => ({
        drawImage: vi.fn(),
        getImageData: () => ({
          data: Uint8Array.from(frames % 4 < 2 ? [255, 0, 0, 255] : [0, 255, 0, 255]),
        }),
      }),
    }
    const create = vi.fn(function () {
      return canvas
    })
    vi.stubGlobal('OffscreenCanvas', create)
    const runtime = {
      capabilities: { visual: true },
      clone: () => ({
        dispose,
        waitVisualFrame: async () => {
          frames++
          return {
            videoSample: { toVideoFrame: () => ({ displayWidth: 1, displayHeight: 1, close }) },
          }
        },
      }),
    }
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    let elapsed = 0
    const later = vi.fn()
    try {
      const result = detectSceneAdv({ ...clip, runtime: { clipRuntime: runtime } } as never, {
        signal: ctrl.signal,
        maxSize: 1,
        onProgress(_current, _total, message) {
          if (ctrl.signal.aborted) later()
          if (!message.includes('开始峰值检测')) return
          if (phase === 'start') ctrl.abort()
          else {
            now.mockImplementation(() => (elapsed += 20))
            setTimeout(() => ctrl.abort(), 0)
          }
        },
      })
      await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      now.mockRestore()
    }
    expect(later).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledOnce()
    expect(canvas).toMatchObject({ width: 0, height: 0 })
    expect(close).toHaveBeenCalledTimes(30)
    expect(dispose).toHaveBeenCalledOnce()
  },
)

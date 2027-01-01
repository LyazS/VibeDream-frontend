import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { detectSceneCuts } from '@/core/agent/ptc/ai/scenes/sceneDetection'
import { runSceneDetector } from '@/core/agent/ptc/ai/scenes/client'
import { sceneFrames } from '@/core/agent/ptc/ai/scenes/frames'
import { probabilitiesToTimelineCutFrames } from '@/core/agent/ptc/ai/scenes/transnetv2/cutPostprocess'
import { detectSceneAdv } from '@/core/agent/ptc/ai/scenes/scene-detector-adv'
import { readFrames } from '@/core/agent/ptc/ai/tracking/reader'

import { detect } from '@/core/agent/ptc/modules/ai/scenes'
import { splitClip } from '@/core/agent/ptc/modules/clip'
import { capture, reference } from '@/core/agent/ptc/modules/snapshots/clips'
import { SnapshotStore } from '@/core/agent/ptc/modules/snapshots/snapshotStore'
import { ExecutionResources } from '@/core/agent/ptc/runtime/resources'
import { getPtcProgress } from '@/core/agent/ptc/runtime/progress'
import type { CallContext } from '@/core/agent/ptc/runtime/execution'

vi.mock('@/core/agent/ptc/modules/timeline', () => ({}))
vi.mock('@/core/asset/files/libraryFileView', () => ({}))
vi.mock('@/core/property-system/clipSnapshot', () => ({}))
vi.mock('@/core/property-system/catalog', () => ({}))
vi.mock('@/core/asset/files', () => ({ assetFiles: {} }))
vi.mock('@/core/agent/ptc/modules/access', () => ({ fileContext: () => ({}) }))
const { start, terminate, created } = vi.hoisted(() => ({
  start: vi.fn(),
  terminate: vi.fn(),
  created: vi.fn(),
}))
const detector = vi.hoisted(() => () => ({
  default: class {
    constructor() {
      created()
    }
    onmessage!: (event: { data: unknown }) => void
    terminate = terminate
    postMessage({ input }: { input: unknown }) {
      start(this.onmessage, input)
    }
  },
}))
vi.mock('@/core/agent/ptc/ai/scenes/transnetv2/transnetv2.worker.ts?worker', detector)
vi.mock('@/core/agent/ptc/ai/scenes/fast.worker.ts?worker', detector)
const file = new File([], 'source.webm')
const range = { timelineStartTime: 0, timelineEndTime: 30, clipStartTime: 0, clipEndTime: 30 }
const { read, dispose, batches, closed } = vi.hoisted(() => ({
  read: vi.fn(),
  dispose: vi.fn(),
  batches: vi.fn(),
  closed: vi.fn(),
}))
vi.mock('@/core/mediabunny/bunny-media', () => ({
  BunnyMedia: class {
    ready = Promise.resolve()
    isWriterVideo = false
    clockwiseRotation = 90
    videoSamplesAtTimestamps = () =>
      async function* (times: number[]) {
        batches(times)
        try {
          for (const time of times) yield await read(time)
        } finally {
          closed()
        }
      }
    dispose = dispose
  },
}))
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('VideoFrame', class {})
})
afterEach(() => vi.unstubAllGlobals())
it.each([
  [[255, 0, 1], []],
  [[255, 0, 2], []],
  [[255, 1, 0], []],
  [[0, 255, 0], [15]],
])('wraps red hues while keeping a real cut to %j in the fast detector', async (rgb, cuts) => {
  let frame = 0
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return {
          drawImage() {},
          getImageData: () => ({ data: [...(frame++ < 15 ? [255, 0, 0] : rgb), 255] }),
        }
      }
    },
  )
  read.mockResolvedValue({
    close() {},
    toVideoFrame: () => ({ displayWidth: 1, displayHeight: 1, close() {} }),
  })
  await expect(
    detectSceneAdv(range, file, {
      maxSize: 1,
      peakDetection: { minProminence: 0.03, minHeight: 0.08, minDistance: 15 },
    }),
  ).resolves.toEqual(cuts)
})

it('adds the timeline offset without narrowing scene coordinates to 32 bits', () => {
  const startFrame = 2 ** 34
  expect(
    probabilitiesToTimelineCutFrames([0, 0, 1, 1, 0, 0], {
      startFrame,
      totalFrames: 6,
      minShotFrames: 1,
    }),
  ).toEqual([startFrame + 3])
})
it.each([false, true])(
  'validates input ranges and numeric scene replies (fast=%s)',
  async (fast) => {
    for (const invalid of [-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1, '9', 9n]) {
      await expect(
        runSceneDetector({ ...range, clipStartTime: invalid as number }, file, {}, fast),
      ).rejects.toThrow(RangeError)
      const next = runSceneDetector(range, file, {}, fast)
      start.mock.lastCall![0]({ data: { id: 1, type: 'done', result: [invalid] } })
      await expect(next).rejects.toThrow('分析线程回复无效')
    }
    expect(created).toHaveBeenCalledTimes(6)
    expect(terminate).toHaveBeenCalledTimes(6)
  },
)
it('terminates silent scene detection and ignores late replies without fallback', async () => {
  const controller = new AbortController()
  const onFallback = vi.fn(),
    onProgress = vi.fn()
  const result = detectSceneCuts(range, file, {
    assertActive: vi.fn(),
    signal: controller.signal,
    onFallback,
    onProgress,
  })
  const send = start.mock.calls[0]![0]
  controller.abort()
  await expect(result).rejects.toBe(controller.signal.reason)
  for (const type of ['progress', 'done', 'error']) send({ data: { id: 1, type, result: [9] } })
  expect(terminate).toHaveBeenCalledOnce()
  expect(onProgress).not.toHaveBeenCalled()
  expect(onFallback).not.toHaveBeenCalled()
  expect(start).toHaveBeenCalledOnce()
  const next = runSceneDetector(range, file, {})
  start.mock.calls[1]![0]({ data: { id: 1, type: 'done', result: [9] } })
  await expect(next).resolves.toEqual([9])
  expect(terminate).toHaveBeenCalledTimes(2)
})
it('starts neither detector after pre-cancellation', async () => {
  const signal = AbortSignal.abort()
  await expect(runSceneDetector(range, file, { signal })).rejects.toBe(signal.reason)
  await expect(detectSceneAdv(range, file, { signal })).rejects.toBe(signal.reason)
  expect(created).not.toHaveBeenCalled()
})
it('requests bounded scene batches and preserves missing samples and fractional source positions', async () => {
  const frameClose = vi.fn(),
    sampleClose = vi.fn()
  read
    .mockImplementation(async (timestamp: number) => ({
      close: sampleClose,
      toVideoFrame: () => ({ timestamp, close: frameClose }),
    }))
    .mockResolvedValueOnce(null)
  const r = { timelineStartTime: 19, timelineEndTime: 319, clipStartTime: 7, clipEndTime: 168 }
  const times = Array.from({ length: 300 }, (_, i) => (7 + (i / 300) * 161) / 30)
  const frames = []
  for await (const { index, frame, rotation } of sceneFrames(file, r)) {
    frames.push([index, frame?.timestamp, rotation])
  }
  expect(batches.mock.calls).toEqual([[times.slice(0, 240)], [times.slice(240)]])
  expect(frames).toEqual(times.map((t, i) => [19 + i, i ? t : undefined, 90]))
  expect(frameClose).toHaveBeenCalledTimes(299)
  expect(sampleClose).toHaveBeenCalledTimes(299)
  expect(closed).toHaveBeenCalledTimes(2)
  expect(dispose).toHaveBeenCalledOnce()
})

it.each(['break', 'error'])(
  'releases a scene batch on %s without obtaining another frame',
  async (reason) => {
    const close = vi.fn(),
      frameClose = vi.fn()
    read.mockResolvedValue({
      close,
      toVideoFrame() {
        if (reason === 'error') throw Error('decoding failed')
        return { close: frameClose }
      },
    })
    const rows = sceneFrames(file, range)
    if (reason === 'break') {
      await rows.next()
      await rows.return()
    } else await expect(rows.next()).rejects.toThrow('decoding failed')
    expect(read).toHaveBeenCalledOnce()
    expect(closed).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(frameClose).toHaveBeenCalledTimes(reason === 'break' ? 1 : 0)
    expect(dispose).toHaveBeenCalledOnce()
  },
)

it('cancels a fast detector stalled while decoding the file', async () => {
  const controller = new AbortController()
  const late = { close: vi.fn(), toVideoFrame: vi.fn() }
  const gate = Promise.withResolvers<typeof late>()
  read.mockReturnValue(gate.promise)
  try {
    const result = detectSceneAdv(range, file, {
      signal: controller.signal,
    })
    await vi.waitFor(() => expect(read).toHaveBeenCalledWith(0))
    controller.abort()
    await expect(result).rejects.toBe(controller.signal.reason)
    expect(dispose).toHaveBeenCalledOnce()
  } finally {
    gate.resolve(late)
  }
  await vi.waitFor(() => expect(late.close).toHaveBeenCalledOnce())
  expect(late.toVideoFrame).not.toHaveBeenCalled()
  expect(closed).toHaveBeenCalledOnce()
})
it('releases a pending frame iterator even when next ignores its signal', async () => {
  const controller = new AbortController()
  const gate = Promise.withResolvers<never>()
  const iterator = { next: vi.fn(() => gate.promise), return: vi.fn(async () => ({ done: true })) }
  const media = {
    width: 100,
    height: 100,
    clockwiseRotation: 0,
    videoSamplesAtTimestamps: () => () => iterator,
  }
  const frames = readFrames(
    media as never,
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
      sampleClose = vi.fn()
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
    read.mockImplementation(async () => {
      frames++
      return {
        toVideoFrame: () => ({ displayWidth: 1, displayHeight: 1, close }),
        close: sampleClose,
      }
    })
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    let elapsed = 0
    const later = vi.fn()
    const progress: number[] = []
    try {
      const result = detectSceneAdv(range, file, {
        signal: ctrl.signal,
        maxSize: 1,
        onProgress(current, total) {
          if (ctrl.signal.aborted) later()
          progress.push(current)
          if (current !== total) return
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
    expect(progress).toEqual([0, 30])
    expect(create).toHaveBeenCalledOnce()
    expect(canvas).toMatchObject({ width: 0, height: 0 })
    expect(close).toHaveBeenCalledTimes(30)
    expect(sampleClose).toHaveBeenCalledTimes(30)
    expect(dispose).toHaveBeenCalledOnce()
  },
)

it('rejects revoked permission before starting the fallback', async () => {
  const assertActive = vi.fn()
  const onFallback = vi.fn()
  const request = detectSceneCuts(range, file, {
    signal: new AbortController().signal,
    assertActive,
    onFallback,
  })
  assertActive.mockImplementation(() => {
    throw Error('permission revoked')
  })
  start.mock.calls[0]![0]({ data: { id: 1, type: 'error', message: 'model failed' } })
  await expect(request).rejects.toThrow('permission revoked')
  expect(onFallback).not.toHaveBeenCalled()
  expect(terminate).toHaveBeenCalledOnce()
})

it('uses one File and the captured range for scene detection and fallback, but rechecks on split', async () => {
  const item = {
    id: 'clip',
    mediaItemId: 'asset',
    mediaType: 'video',
    trackId: 'track',
    timeRange: { ...range },
    timelineStatus: 'ready',
  }
  const media = { getOriFile: vi.fn(() => file) }
  const getMediaItem = vi.fn().mockReturnValue({
    id: 'asset',
    mediaStatus: 'ready',
    runtime: { bunny: { bunnyMedia: media } },
  })
  const getTimelineItem = vi.fn(() => item)
  const split = vi.fn()
  const snapshots = new SnapshotStore()
  const resources = new ExecutionResources()
  const ref = snapshots.addClip({
    ...capture(item as never),
    value: reference(item as never),
    options: {},
  })
  const ctx = {
    method: 'ai.detectScenes',
    assertActive: vi.fn(),
    execution: {
      store: { getTimelineItem, getMediaItem, splitTimelineItemAtTimeWithHistory: split },
      snapshots,
      resources,
      toolCallId: 'detect',
      signal: new AbortController().signal,
    },
  } as unknown as CallContext
  const result = detect(ctx, { name: 'ai.detectScenes', args: [null], refs: [ref] })
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
  item.timeRange.timelineStartTime = 20
  getMediaItem.mockReturnValue(undefined)
  const send = start.mock.calls[0]![0]
  send({ data: { id: 1, type: 'progress', event: { current: 1, total: 4 } } })
  expect(getPtcProgress('detect')?.percent).toBe(25)
  send({ data: { id: 1, type: 'error', message: 'model failed' } })
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2))
  for (const [, input] of start.mock.calls) {
    expect(input.file).toBe(file)
    expect(input).toEqual({ file, timeRange: range })
  }
  const fallback = start.mock.calls[1]![0]
  fallback({ data: { id: 1, type: 'progress', event: { current: 1, total: 2 } } })
  expect(getPtcProgress('detect')?.percent).toBe(50)
  fallback({ data: { id: 1, type: 'done', result: [9] } })
  const cuts = await result
  expect(cuts.value).toEqual({ timeBase: 'source', frames: [9] })
  expect(snapshots.scenes.get(cuts.ref)).toBe(ref)
  expect(media.getOriFile).toHaveBeenCalledOnce()
  expect(getTimelineItem).toHaveBeenCalledOnce()
  expect(getMediaItem).toHaveBeenCalledOnce()
  expect(terminate).toHaveBeenCalledTimes(2)
  expect(getPtcProgress('detect')).toBeUndefined()
  expect(resources.size).toBe(0)
  await expect(
    splitClip(
      { ...ctx, method: 'clip.split' },
      { name: 'clip.split', refs: [ref, cuts.ref], args: [null, cuts.value] },
    ),
  ).rejects.toMatchObject({ code: 'clip_changed' })
  expect(getMediaItem).toHaveBeenCalledTimes(2)
  expect(split).not.toHaveBeenCalled()
})

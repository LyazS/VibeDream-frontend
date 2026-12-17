import { times, spanUs } from './helpers/tracking'
import { encodeTrack, indexTrackData } from '@/core/tracking/binary'
import { runSmoothing } from '@/core/tracking/smoothingClient'
import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readSubjectTrackIndex } from '@/core/tracking/storage'
import { ModuleRegistry, MODULE_NAMES } from '@/core/modules/ModuleRegistry'
import {
  createUnifiedMediaBunnyModule,
  type UnifiedMediaBunnyModule,
} from '@/core/modules/UnifiedMediaBunnyModule'
import { createUnifiedPlaybackModule } from '@/core/modules/UnifiedPlaybackModule'

const preview = vi.hoisted(() => ({
  tick: undefined as (() => void) | undefined,
  render: vi.fn(),
  clearBuffers: vi.fn(),
}))

vi.mock('@/core/tracking/smoothingClient', () => ({ runSmoothing: vi.fn() }))
vi.mock('@/core/tracking/storage', () => ({ readSubjectTrackIndex: vi.fn() }))
vi.mock('mediabunny', () => ({ canEncodeAudio: async () => true }))
vi.mock('@mediabunny/mp3-encoder', () => ({ registerMp3Encoder: vi.fn() }))
vi.mock('@/core/mediabunny/worker-timer', () => ({
  workerTimer(tick: () => void) {
    preview.tick = tick
    return () => {
      preview.tick = undefined
    }
  },
}))
vi.mock('@/core/mediabunny/TimelineItemsBufferManager', () => ({
  TimelineItemsBufferManager: class {
    getItemsForRendering(items: unknown[]) {
      return items
    }
    shouldUpdateBuffer = () => false
    getBufferedItemIds = () => new Set()
    getRetainedItemIds = () => null
    clearBuffers = preview.clearBuffers
  },
}))
vi.mock('@/core/utils/animationInterpolation', () => ({ applyAnimationToConfig: vi.fn() }))
vi.mock('@/core/timelineitem/queries', () => ({
  TimelineItemQueries: {
    isVideoTimelineItem: (item: { mediaType: string }) => item.mediaType === 'video',
    isAudioTimelineItem: (item: { mediaType: string }) => item.mediaType === 'audio',
    getResolvedRenderConfig: () => ({ audio: {} }),
  },
}))
vi.mock('@/core/utils/timelineFrameCapture', () => ({}))
vi.mock('@/core/webgl2/renderer/TimelineWebGLRenderer', () => ({
  TimelineWebGLRenderer: class {
    render = preview.render
    clear = vi.fn()
    dispose = vi.fn()
  },
}))
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

let mediaBunny: UnifiedMediaBunnyModule | undefined

async function setUp(
  endFrameN: number,
  timelineItems: { id: string }[] = [],
  mediaItems: { id: string }[] = [],
  effects: {
    id: string
    trackId: string
    timeRange: { timelineStartTime: number; timelineEndTime: number }
  }[] = [],
) {
  const audioContext = {
    currentTime: 0,
    state: 'running' as AudioContextState,
    destination: {},
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createGain: () => ({ connect: vi.fn(), gain: { value: 1 } }),
    createBufferSource: vi.fn(() => ({
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      playbackRate: { value: 1 },
    })),
  }
  vi.stubGlobal('AudioContext', function () {
    return audioContext
  })

  const registry = new ModuleRegistry()
  registry.register(MODULE_NAMES.TIMELINE, {
    timelineItems: ref(timelineItems),
    getTimelineItem: (id: string) => timelineItems.find((item) => item.id === id),
    customEffectItems: ref(effects),
  })
  registry.register(MODULE_NAMES.MEDIA_ASSET, {
    mediaItems: ref(mediaItems),
    getMediaItem: (id: string) => mediaItems.find((media) => media.id === id),
  })
  registry.register(MODULE_NAMES.CONFIG, {})
  registry.register(MODULE_NAMES.TRACK, { getTrack: () => ({ isVisible: true }) })
  const selectedClipTimelineItemId = ref<string | null>(null)
  registry.register(MODULE_NAMES.SELECTION, { selectedClipTimelineItemId })
  const playback = createUnifiedPlaybackModule(registry)
  mediaBunny = createUnifiedMediaBunnyModule(registry, ref(endFrameN), {
    currentFrame: playback.currentFrame,
    isPlaying: playback.isPlaying,
    onFrame: playback.onPreviewFrame,
    onEnded: playback.onPreviewEnded,
  })
  registry.register(MODULE_NAMES.MEDIABUNNY, mediaBunny)
  await mediaBunny.setCanvas({ width: 1280, height: 720 } as HTMLCanvasElement)
  return { audioContext, playback, selectedClipTimelineItemId }
}

function clipWithDecoder(
  tickN: ReturnType<typeof vi.fn>,
  endFrameN: number,
  options: { visual?: boolean } = {},
) {
  const visual = options.visual ?? true
  const timeRange = {
    timelineStartTime: 0,
    timelineEndTime: endFrameN,
    clipStartTime: 0,
    clipEndTime: endFrameN,
  }
  let cachedVisualFrame: unknown = null
  const visualTasks = new Map<number, Promise<unknown>>()
  const readVisualFrame = (frameNumber: number) => {
    if (!visual) return Promise.resolve(null)
    if ((cachedVisualFrame as { frameNumber?: number } | null)?.frameNumber === frameNumber) {
      return Promise.resolve(cachedVisualFrame)
    }
    const existing = visualTasks.get(frameNumber)
    if (existing) return existing

    const task = tickN(BigInt(frameNumber), false, true).then(
      (result: { video?: { close: () => void } | null }) => {
        if (!result.video) return null
        cachedVisualFrame = {
          timeRange,
          frameNumber,
          videoSample: result.video,
          clockwiseRotation: 0,
        }
        return cachedVisualFrame
      },
    )
    visualTasks.set(frameNumber, task)
    void task.then(
      () => visualTasks.delete(frameNumber),
      () => visualTasks.delete(frameNumber),
    )
    return task
  }
  const clipRuntime = {
    mediaType: 'video',
    capabilities: { visual, audio: true, exact: true },
    timeRange,
    prepare: async () => {},
    peekVisualFrame: (frameNumber: number) => {
      void readVisualFrame(frameNumber)
      return cachedVisualFrame
    },
    waitVisualFrame: async (frameNumber: number) => await readVisualFrame(frameNumber),
    requestAudioFrames: async (frameNumber: number, onChunk: (chunk: unknown) => void) => {
      const result = await tickN(BigInt(frameNumber), true, false)
      for (const chunk of result.audio ?? []) onChunk(chunk)
    },
    waitAudioFrames: async (frameNumber: number) => {
      const result = await tickN(BigInt(frameNumber), true, false)
      return result.audio ?? []
    },
    setTimeRange: () => {},
    releasePreviewResources: vi.fn(),
    getPlaybackRate: () => 1,
    clone: () => clipRuntime,
    dispose: async () => {},
  }
  return {
    id: 'clip',
    mediaType: 'video',
    trackId: 'track',
    timeRange,
    runtime: { clipRuntime },
  }
}

async function tickPreview() {
  vi.advanceTimersByTime(34)
  preview.tick?.()
  await nextTick()
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(async () => {
  await mediaBunny?.destroy()
  mediaBunny = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('renders raw while smoothing and refreshes the paused frame without another timer tick', async () => {
  const pending = deferred<Awaited<ReturnType<typeof readSubjectTrackIndex>>>()
  vi.mocked(readSubjectTrackIndex).mockReturnValueOnce(pending.promise)
  const tick = vi.fn(async () => ({ video: { close: vi.fn() } }))
  const source = {
    ...clipWithDecoder(tick, 60),
    id: 'source',
    mediaItemId: 'asset',
    baseRenderConfig: { visual: { x: 10, y: 20, width: 100, height: 100, rotation: 0 } },
  }
  const target = {
    ...clipWithDecoder(tick, 60),
    motionFollow: {
      positionSmoothing: 60,
      sizeSmoothing: 70,
      followSize: false,
      enabled: true,
      source: { clipId: source.id, subjectTrackId: 'runner' },
    },
  }
  const media = {
    id: 'asset',
    metadata: { subjectTracks: [{ id: 'runner', ...spanUs(0, 30), dataHash: 'v1' }] },
    runtime: { bunny: { bunnyMedia: { width: 100, height: 100 } } },
  }
  await setUp(60, [target, source], [media])
  await tickPreview()
  await tickPreview()
  expect(preview.render).toHaveBeenCalledTimes(2)
  expect(target.runtime).toMatchObject({ motion: { status: 'loadingTrack' } })
  const worker = deferred<Float32Array>()
  vi.mocked(runSmoothing).mockReturnValueOnce(worker.promise)
  const { blob, stats } = encodeTrack(
    {
      0: { box: [70, 45, 10, 10], score: 1 },
      1: { box: [71, 45, 10, 10], score: 1 },
      2: { box: [70, 45, 10, 10], score: 1 },
    },
    times,
  )
  pending.resolve(indexTrackData(await blob.arrayBuffer(), stats))
  await vi.waitFor(() =>
    expect(target.runtime).toMatchObject({
      motion: { status: 'smoothing', origin: { x: 35, y: 20 } },
    }),
  )
  const renders = preview.render.mock.calls.length
  worker.resolve(new Float32Array([50, 50, 0, 0, 50, 50, 0, 0, 50, 50, 0, 0]))
  await vi.waitFor(() => expect(preview.render.mock.calls.length).toBeGreaterThan(renders))
  expect(target.runtime).toMatchObject({ motion: { origin: { x: 20, y: 20 }, scale: 1 } })
  expect(readSubjectTrackIndex).toHaveBeenCalledOnce()
  expect(media.runtime).toHaveProperty('trackingCache')
  await mediaBunny!.destroy()
  mediaBunny = undefined
  expect(media.runtime).not.toHaveProperty('trackingCache')
})

it('updates the playhead immediately and samples the latest seek on the throttled preview', async () => {
  const tickN = vi.fn(async () => ({ state: 'success', video: { close: vi.fn() } }))
  const { playback } = await setUp(180, [clipWithDecoder(tickN, 180)])

  playback.seekToFrame(10)
  expect(playback.currentFrame.value).toBe(10)
  expect(tickN).not.toHaveBeenCalled()
  await nextTick()
  await tickPreview()

  playback.seekToFrame(40)
  await nextTick()
  playback.seekToFrame(120)
  expect(playback.currentFrame.value).toBe(120)
  await nextTick()
  await tickPreview()
  expect(tickN.mock.calls).toEqual([[10n, false, true]])

  await tickPreview()
  expect(tickN.mock.calls).toEqual([
    [10n, false, true],
    [120n, false, true],
  ])
  expect(preview.render.mock.lastCall?.[1]).toBe(120)
})

it('starts playing from the latest target while a throttled seek is pending', async () => {
  const { audioContext, playback } = await setUp(180)
  playback.seekToFrame(10)
  await nextTick()
  await tickPreview()
  playback.seekToFrame(30)
  await nextTick()
  expect(preview.render.mock.lastCall?.[1]).toBe(10)

  await playback.play()
  await tickPreview()
  await tickPreview()
  audioContext.currentTime = 1
  await tickPreview()
  expect(playback.currentFrame.value).toBe(60)
  expect(preview.render.mock.lastCall?.[1]).toBe(60)
})

it.each(['natural end', 'manual pause'] as const)(
  'clears queued and in-flight audio on %s',
  async (reason) => {
    const decodedAudio = { state: 'success', audio: [{ buffer: {}, timestamp: 0.25 }] }
    const pendingDecode = deferred<typeof decodedAudio>()
    const tickN = vi
      .fn()
      .mockResolvedValueOnce(decodedAudio)
      .mockReturnValueOnce(pendingDecode.promise)
      .mockResolvedValue({ state: 'outofrange' })
    const { audioContext, playback } = await setUp(60, [
      clipWithDecoder(tickN, 60, { visual: false }),
    ])

    await playback.play()
    audioContext.currentTime = 0.25
    await tickPreview()
    expect(playback.currentFrame.value).toBe(7)
    expect(audioContext.createBufferSource).toHaveBeenCalledOnce()

    audioContext.currentTime = 0.5
    await tickPreview()
    expect(tickN).toHaveBeenCalledTimes(2)

    if (reason === 'natural end') {
      audioContext.currentTime = 2
      await tickPreview()
    } else {
      await playback.pause()
    }

    expect(playback.isPlaying.value).toBe(false)
    expect(playback.currentFrame.value).toBe(reason === 'natural end' ? 60 : 15)
    expect(audioContext.createBufferSource.mock.results[0]?.value.stop).toHaveBeenCalledOnce()

    pendingDecode.resolve(decodedAudio)
    await tickPreview()
    expect(audioContext.createBufferSource).toHaveBeenCalledOnce()
    expect(preview.render.mock.lastCall?.[1]).toBe(playback.currentFrame.value)
  },
)

it('restarts preview audio after pausing and keeps the new request registered', async () => {
  const decodedAudio = { state: 'success', audio: [{ buffer: {}, timestamp: 0.25 }] }
  const firstRequest = deferred<typeof decodedAudio>()
  const secondRequest = deferred<typeof decodedAudio>()
  const tickN = vi
    .fn()
    .mockReturnValueOnce(firstRequest.promise)
    .mockReturnValueOnce(secondRequest.promise)
  const { audioContext, playback } = await setUp(60, [
    clipWithDecoder(tickN, 60, { visual: false }),
  ])

  await playback.play()
  audioContext.currentTime = 0.25
  await tickPreview()
  expect(tickN).toHaveBeenCalledTimes(1)

  await playback.pause()
  await playback.play()
  await tickPreview()
  expect(tickN).toHaveBeenCalledTimes(2)

  // 请求 A 已失效，返回结果不能排队，也不能清掉请求 B 的登记。
  firstRequest.resolve(decodedAudio)
  audioContext.currentTime = 0.5
  await tickPreview()
  expect(audioContext.createBufferSource).not.toHaveBeenCalled()
  expect(tickN).toHaveBeenCalledTimes(2)

  secondRequest.resolve(decodedAudio)
  await tickPreview()
  expect(audioContext.createBufferSource).toHaveBeenCalledOnce()
})

it('cancels a pending start when the user pauses during audio resume', async () => {
  const { audioContext, playback } = await setUp(60)
  const waitingForAudio = deferred<void>()
  audioContext.state = 'suspended'
  audioContext.resume.mockReturnValueOnce(waitingForAudio.promise)

  const starting = playback.play()
  await playback.pause()
  waitingForAudio.resolve(undefined)
  await starting
  expect(playback.isPlaying.value).toBe(false)

  await playback.play()
  expect(playback.isPlaying.value).toBe(true)
})

it('applies the paused seek queued behind the preview throttle before starting playback', async () => {
  const tickN = vi.fn(async () => ({ state: 'success' }))
  const { playback } = await setUp(180, [clipWithDecoder(tickN, 180, { visual: false })])

  await playback.play()
  await tickPreview()
  await playback.pause()

  // 拖动播放头时第一次定位立即生效，最后一次落在 100ms 节流的尾调用里。
  playback.seekToFrame(30)
  await nextTick()
  playback.seekToFrame(120)
  await nextTick()

  preview.clearBuffers.mockClear()
  await playback.play()

  // 起播必须先把还没执行的定位落实，否则预览缓存会停在 seek 之前的旧帧上。
  expect(preview.clearBuffers).toHaveBeenCalledOnce()
  expect(playback.currentFrame.value).toBe(120)
  expect(playback.isPlaying.value).toBe(true)
})

it('does not reset the preview pipeline when the playhead is already applied', async () => {
  const { playback } = await setUp(180)

  playback.seekToFrame(30)
  await nextTick()
  await tickPreview()

  preview.clearBuffers.mockClear()
  await playback.play()

  expect(playback.isPlaying.value).toBe(true)
  expect(preview.clearBuffers).not.toHaveBeenCalled()
})

it('keeps the displayed preview frame while seeking and drops it on stop', async () => {
  const tickN = vi.fn(async () => ({ state: 'success' }))
  const item = clipWithDecoder(tickN, 180, { visual: false })
  const { playback } = await setUp(180, [item])
  const release = item.runtime.clipRuntime.releasePreviewResources

  playback.seekToFrame(30)
  await nextTick()
  expect(release).toHaveBeenLastCalledWith({ keepVisualFrame: true })

  await playback.stop()
  expect(release).toHaveBeenLastCalledWith({})
})

it('previews a selected single-frame effect with its whole scene, then returns to the next clip at the unchanged playhead', async () => {
  const left = vi.fn(async () => ({ video: { close: vi.fn() } }))
  const right = vi.fn(async () => ({ video: { close: vi.fn() } }))
  const a = clipWithDecoder(left, 30)
  const b = { ...clipWithDecoder(right, 60), id: 'next' }
  b.timeRange.timelineStartTime = 30
  const effects = [
    { id: 'last', trackId: 'fx', timeRange: { timelineStartTime: 29, timelineEndTime: 30 } },
    { id: 'next-effect', trackId: 'fx', timeRange: { timelineStartTime: 30, timelineEndTime: 60 } },
  ]
  const { playback, selectedClipTimelineItemId } = await setUp(60, [a, b], [], effects)
  selectedClipTimelineItemId.value = 'last'
  playback.seekToFrame(30)
  await nextTick()
  await tickPreview()
  await tickPreview()
  expect(playback.currentFrame.value).toBe(30)
  expect(preview.render.mock.lastCall?.[1]).toBe(29)
  expect(preview.render.mock.lastCall?.[2].get('clip').frameNumber).toBe(29)
  expect(right).not.toHaveBeenCalled()
  selectedClipTimelineItemId.value = null
  await tickPreview()
  await tickPreview()
  expect(preview.render.mock.lastCall?.[1]).toBe(30)
  expect(preview.render.mock.lastCall?.[2].get('next').frameNumber).toBe(30)
})

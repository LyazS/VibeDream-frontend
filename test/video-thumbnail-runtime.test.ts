import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MODULE_NAMES, type ModuleRegistry } from '@/core/modules/ModuleRegistry'
import { createUnifiedVideoThumbnailModule } from '@/core/modules/UnifiedVideoThumbnailModule'
import { MediaBunnyTimelineClipRuntime } from '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
import type {
  IteratedVisualFrame,
  TimelineClipRuntime,
} from '@/core/timelineitem/runtime/TimelineClipRuntime'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import type { VideoSample, WrappedAudioBuffer } from 'mediabunny'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { ThumbnailBatchRequest } from '@/core/types/thumbnail'

vi.mock('@/core/mediaitem/queries', () => ({
  MediaItemQueries: {
    isVideo: (item: { mediaType: string }) => item.mediaType === 'video',
    isImage: (item: { mediaType: string }) => item.mediaType === 'image',
  },
}))

vi.mock('@/core/bunnyUtils/thumbUtils', () => ({
  calculateThumbnailSize: vi.fn(() => ({ containerWidth: 100, containerHeight: 60 })),
  createCanvasWithSize: vi.fn(() => ({ canvas: {}, ctx: {} })),
  createThumbnailCanvas: vi.fn(),
  drawImageOnCanvas: vi.fn(),
  canvasToBlob: vi.fn(async () => 'blob:thumbnail'),
}))

const timeRange = {
  timelineStartTime: 0,
  timelineEndTime: 10,
  clipStartTime: 0,
  clipEndTime: 100,
}

function createRequest(): ThumbnailBatchRequest {
  return {
    timelineItemId: 'timeline-item',
    timestamp: 1,
    thumbnailLayout: [
      {
        index: 0,
        framePosition: 20,
        timelineFramePosition: 2,
        pixelPosition: 0,
        thumbnailUrl: null,
      },
      {
        index: 1,
        framePosition: 96,
        timelineFramePosition: 9,
        pixelPosition: 50,
        thumbnailUrl: null,
      },
    ],
  }
}

function createVideoItem(runtime: TimelineClipRuntime): UnifiedTimelineItemData<'video'> {
  return {
    id: 'timeline-item',
    mediaItemId: 'media-item',
    mediaType: 'video',
    trackId: 'track',
    timelineStatus: 'ready',
    timeRange,
    baseRenderConfig: { visual: {} },
    runtime: {
      isInitialized: true,
      clipRuntime: runtime,
    },
  } as UnifiedTimelineItemData<'video'>
}

function createMediaItem(): UnifiedMediaItemData {
  return {
    id: 'media-item',
    mediaType: 'video',
    mediaStatus: 'ready',
    runtime: {
      bunny: {
        originalWidth: 1920,
        originalHeight: 1080,
      },
    },
  } as UnifiedMediaItemData
}

function createRegistry(item: UnifiedTimelineItemData<'video'>): ModuleRegistry {
  const modules = new Map<string, unknown>([
    [MODULE_NAMES.TIMELINE, { getTimelineItem: () => item }],
    [MODULE_NAMES.MEDIA_ASSET, { getMediaItem: () => createMediaItem() }],
  ])

  return {
    get: <T>(name: string) => modules.get(name) as T,
  } as ModuleRegistry
}

function createIteratedVisualFrame(clipFrame: number): IteratedVisualFrame {
  return {
    clipFrame,
    videoFrame: { close: vi.fn() } as VideoFrame,
    clockwiseRotation: 0,
  }
}

function createBunnyMedia(
  createIterator: (
    timestamps: Iterable<number>,
  ) => AsyncGenerator<VideoSample | null, void, unknown>,
): BunnyMedia {
  const readAtTimestamps = vi.fn((timestamps: Iterable<number>) => createIterator(timestamps))
  return {
    ready: Promise.resolve(),
    duration: 100 / 30,
    durationN: 100n,
    clockwiseRotation: 0,
    videoSamplesAtTimestamps: vi.fn(() => readAtTimestamps),
    videoGetSample: vi.fn(() => null),
    audioBuffersFunc: vi.fn(() => null),
    dispose: vi.fn(async () => {}),
  } as unknown as BunnyMedia
}
function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

async function flushMicrotasks(count = 12): Promise<void> {
  for (let index = 0; index < count; index++) {
    await Promise.resolve()
  }
}

function createVideoSamplePair() {
  const sourceClose = vi.fn()
  const cachedClose = vi.fn()
  const cachedSample = {
    close: cachedClose,
    clone: vi.fn(),
  } as unknown as VideoSample
  const sourceSample = {
    close: sourceClose,
    clone: vi.fn(() => cachedSample),
  } as unknown as VideoSample
  return { sourceSample, sourceClose, cachedClose }
}

describe('UnifiedVideoThumbnailModule runtime isolation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('uses one runtime clone for a video thumbnail batch and disposes it afterwards', async () => {
    const sourceIterateVisualFrames = vi.fn()
    const cloneIterateVisualFrames = vi.fn(async function* (clipFrames: Iterable<number>) {
      for (const clipFrame of clipFrames) {
        yield createIteratedVisualFrame(clipFrame)
      }
    })
    const cloneDispose = vi.fn(async () => {})
    const clonedRuntime = {
      capabilities: { visual: true, audio: false, exact: true },
      timeRange,
      iterateVisualFrames: cloneIterateVisualFrames,
      dispose: cloneDispose,
    } as unknown as TimelineClipRuntime
    const sourceRuntime = {
      capabilities: { visual: true, audio: false, exact: true },
      clone: vi.fn(() => clonedRuntime),
      iterateVisualFrames: sourceIterateVisualFrames,
    } as unknown as TimelineClipRuntime
    const timelineItem = createVideoItem(sourceRuntime)
    const thumbnailModule = createUnifiedVideoThumbnailModule(createRegistry(timelineItem))

    await thumbnailModule.requestThumbnails(createRequest())
    await vi.advanceTimersByTimeAsync(333)

    expect(sourceRuntime.clone).toHaveBeenCalledOnce()
    expect(sourceIterateVisualFrames).not.toHaveBeenCalled()
    expect(cloneIterateVisualFrames).toHaveBeenCalledOnce()
    expect(cloneIterateVisualFrames.mock.calls[0]?.[0]).toEqual([20, 96])
    expect(cloneDispose).toHaveBeenCalledOnce()
  })

  it('disposes the video thumbnail runtime clone when frame reading fails', async () => {
    const cloneDispose = vi.fn(async () => {})
    const cloneIterateVisualFrames = vi.fn(async function* () {
      throw new Error('decode failed')
    })
    const clonedRuntime = {
      capabilities: { visual: true, audio: false, exact: true },
      timeRange,
      iterateVisualFrames: cloneIterateVisualFrames,
      dispose: cloneDispose,
    } as unknown as TimelineClipRuntime
    const sourceRuntime = {
      capabilities: { visual: true, audio: false, exact: true },
      clone: vi.fn(() => clonedRuntime),
    } as unknown as TimelineClipRuntime
    const timelineItem = createVideoItem(sourceRuntime)
    const thumbnailModule = createUnifiedVideoThumbnailModule(createRegistry(timelineItem))

    await thumbnailModule.requestThumbnails(createRequest())
    await vi.advanceTimersByTimeAsync(333)

    expect(sourceRuntime.clone).toHaveBeenCalledOnce()
    expect(cloneDispose).toHaveBeenCalledOnce()
  })
  it('reads exact frames directly from MediaBunny and keeps clone readers independent', async () => {
    const sampleTimestamps: number[] = []
    const sourceCloses = [vi.fn(), vi.fn()]
    let sampleIndex = 0
    const getSample = vi.fn(async (timestamp: number) => {
      sampleTimestamps.push(timestamp)
      const sourceSample = {
        close: sourceCloses[sampleIndex],
        clone: vi.fn(),
      } as unknown as VideoSample
      sampleIndex++
      return sourceSample
    })
    const media = {
      ready: Promise.resolve(),
      duration: 100 / 30,
      durationN: 100n,
      clockwiseRotation: 0,
      videoSamplesAtTimestamps: vi.fn(() => null),
      videoGetSample: vi.fn(() => getSample),
      audioBuffersFunc: vi.fn(() => null),
      dispose: vi.fn(async () => {}),
    } as unknown as BunnyMedia

    const runtime = new MediaBunnyTimelineClipRuntime('video', media, timeRange)
    const clonedRuntime = runtime.clone()

    const firstFrame = await runtime.waitVisualFrame(2)
    const clonedFrame = await clonedRuntime.waitVisualFrame(2)

    expect(firstFrame?.videoSample).toBeTruthy()
    expect(clonedFrame?.videoSample).toBeTruthy()
    expect(sampleTimestamps).toEqual([20 / 30, 20 / 30])

    await runtime.dispose()
    await clonedRuntime.dispose()

    expect(sourceCloses[0]).toHaveBeenCalledOnce()
    expect(sourceCloses[1]).toHaveBeenCalledOnce()
    expect(media.dispose).not.toHaveBeenCalled()
  })

  it('closes each yielded VideoFrame and VideoSample when iteration advances or ends', async () => {
    const frameCloses = [vi.fn(), vi.fn()]
    const sampleCloses = [vi.fn(), vi.fn()]
    const media = createBunnyMedia((timestamps) => {
      const samples = [...timestamps].map(
        (_, index) =>
          ({
            close: sampleCloses[index],
            clone: vi.fn(),
            toVideoFrame: vi.fn(() => ({ close: frameCloses[index] }) as VideoFrame),
          }) as unknown as VideoSample,
      )

      return (async function* () {
        for (const sample of samples) {
          yield sample
        }
      })()
    })
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, timeRange)
    const iterator = runtime.iterateVisualFrames([20, 96])

    await iterator.next()
    expect(frameCloses[0]).not.toHaveBeenCalled()
    expect(sampleCloses[0]).not.toHaveBeenCalled()

    await iterator.next()
    expect(frameCloses[0]).toHaveBeenCalledOnce()
    expect(sampleCloses[0]).toHaveBeenCalledOnce()
    expect(frameCloses[1]).not.toHaveBeenCalled()
    expect(sampleCloses[1]).not.toHaveBeenCalled()

    await iterator.return()
    expect(frameCloses[1]).toHaveBeenCalledOnce()
    expect(sampleCloses[1]).toHaveBeenCalledOnce()
    await runtime.dispose()
  })
  it('coalesces preview requests on one independent video iterator', async () => {
    const firstSampleGate = createDeferred<VideoSample>()
    const iteratorInputs: number[] = []
    let iteratorIndex = 0
    const readAtTimestamps = vi.fn((timestamps: Iterable<number>) => {
      const timestampIterator = timestamps[Symbol.iterator]()
      const currentIterator = iteratorIndex++

      return (async function* () {
        const first = timestampIterator.next()
        if (first.done) return
        iteratorInputs.push(first.value)

        if (currentIterator === 0) {
          yield await firstSampleGate.promise
        } else {
          yield createVideoSamplePair().sourceSample
        }

        while (true) {
          const next = timestampIterator.next()
          if (next.done) return
          yield createVideoSamplePair().sourceSample
        }
      })()
    })
    const media = {
      ready: Promise.resolve(),
      duration: 4,
      durationN: 120n,
      clockwiseRotation: 0,
      videoSamplesAtTimestamps: vi.fn(() => readAtTimestamps),
      videoGetSample: vi.fn(() => null),
      audioBuffersFunc: vi.fn(() => null),
      dispose: vi.fn(async () => {}),
    } as unknown as BunnyMedia
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: 0,
      timelineEndTime: 120,
      clipStartTime: 0,
      clipEndTime: 120,
    })
    const firstPair = createVideoSamplePair()

    expect(runtime.peekVisualFrame(2)).toBeNull()
    await flushMicrotasks()
    runtime.peekVisualFrame(3)
    runtime.peekVisualFrame(9)
    firstSampleGate.resolve(firstPair.sourceSample)
    await flushMicrotasks(30)

    expect(readAtTimestamps).toHaveBeenCalledTimes(2)
    expect(iteratorInputs).toHaveLength(2)
    expect(runtime.peekVisualFrame(9)?.frameNumber).toBe(9)
    expect(firstPair.sourceClose).toHaveBeenCalledOnce()

    await runtime.dispose()
  })

  it('commits completed preview frames before seeking to the latest target', async () => {
    const sampleGates = new Map<number, ReturnType<typeof createDeferred<void>>>([
      [100, createDeferred<void>()],
      [101, createDeferred<void>()],
      [105, createDeferred<void>()],
      [110, createDeferred<void>()],
    ])
    const samplePairs = new Map<number, ReturnType<typeof createVideoSamplePair>>(
      [100, 101, 105, 110].map((frame) => [frame, createVideoSamplePair()]),
    )
    const requestedFrames: number[] = []
    const iteratorStarts: number[] = []
    const readAtTimestamps = vi.fn((timestamps: Iterable<number>) => {
      const timestampIterator = timestamps[Symbol.iterator]()
      let isFirstRequest = true

      return (async function* () {
        let next = timestampIterator.next()
        while (!next.done) {
          const frame = Math.round(next.value * 30)
          requestedFrames.push(frame)
          if (isFirstRequest) {
            iteratorStarts.push(frame)
            isFirstRequest = false
          }

          const pair = samplePairs.get(frame)
          const gate = sampleGates.get(frame)
          if (!pair || !gate) return

          yield await gate.promise.then(() => pair.sourceSample)
          next = timestampIterator.next()
        }
      })()
    })
    const media = {
      ready: Promise.resolve(),
      duration: 4,
      durationN: 120n,
      clockwiseRotation: 0,
      videoSamplesAtTimestamps: vi.fn(() => readAtTimestamps),
      videoGetSample: vi.fn(() => null),
      audioBuffersFunc: vi.fn(() => null),
      dispose: vi.fn(async () => {}),
    } as unknown as BunnyMedia
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: 0,
      timelineEndTime: 120,
      clipStartTime: 0,
      clipEndTime: 120,
    })

    expect(runtime.peekVisualFrame(100)).toBeNull()
    await flushMicrotasks()
    sampleGates.get(100)!.resolve()
    await flushMicrotasks(20)
    expect(runtime.peekVisualFrame(100)?.frameNumber).toBe(100)

    runtime.peekVisualFrame(101)
    await flushMicrotasks()
    runtime.peekVisualFrame(102)
    runtime.peekVisualFrame(103)
    runtime.peekVisualFrame(104)
    runtime.peekVisualFrame(105)
    sampleGates.get(101)!.resolve()
    await flushMicrotasks(20)

    expect(runtime.peekVisualFrame(105)?.frameNumber).toBe(101)
    expect(iteratorStarts).toEqual([100, 105])
    expect(requestedFrames).toEqual([100, 101, 105])

    for (let frame = 106; frame <= 110; frame++) {
      runtime.peekVisualFrame(frame)
    }
    sampleGates.get(105)!.resolve()
    await flushMicrotasks(20)

    expect(runtime.peekVisualFrame(110)?.frameNumber).toBe(105)
    expect(iteratorStarts).toEqual([100, 105, 110])
    expect(requestedFrames).toEqual([100, 101, 105, 110])

    sampleGates.get(110)!.resolve()
    await flushMicrotasks(20)
    expect(runtime.peekVisualFrame(110)?.frameNumber).toBe(110)

    await runtime.dispose()
  })

  it('restarts the preview iterator when seeking beyond the forward decode window', async () => {
    const firstSampleGate = createDeferred<VideoSample>()
    const iteratorStarts: number[] = []
    let iteratorIndex = 0
    const readAtTimestamps = vi.fn((timestamps: Iterable<number>) => {
      const timestampIterator = timestamps[Symbol.iterator]()
      const currentIterator = iteratorIndex++

      return (async function* () {
        const first = timestampIterator.next()
        if (first.done) return
        iteratorStarts.push(first.value)

        if (currentIterator === 0) {
          yield await firstSampleGate.promise
          return
        }

        yield createVideoSamplePair().sourceSample
      })()
    })
    const media = {
      ready: Promise.resolve(),
      duration: 4,
      durationN: 120n,
      clockwiseRotation: 0,
      videoSamplesAtTimestamps: vi.fn(() => readAtTimestamps),
      videoGetSample: vi.fn(() => null),
      audioBuffersFunc: vi.fn(() => null),
      dispose: vi.fn(async () => {}),
    } as unknown as BunnyMedia
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: 0,
      timelineEndTime: 120,
      clipStartTime: 0,
      clipEndTime: 120,
    })
    const firstPair = createVideoSamplePair()

    expect(runtime.peekVisualFrame(2)).toBeNull()
    await flushMicrotasks()
    runtime.peekVisualFrame(90)
    firstSampleGate.resolve(firstPair.sourceSample)
    await flushMicrotasks(30)

    expect(readAtTimestamps).toHaveBeenCalledTimes(2)
    expect(iteratorStarts[0]).toBeCloseTo(2 / 30)
    expect(iteratorStarts[1]).toBeCloseTo(90 / 30)
    expect(runtime.peekVisualFrame(90)?.frameNumber).toBe(90)
    expect(firstPair.sourceClose).toHaveBeenCalledOnce()

    await runtime.dispose()
  })
  it('releases preview samples and rebuilds the iterator when reused', async () => {
    const firstPair = createVideoSamplePair()
    const secondPair = createVideoSamplePair()
    const pairs = [firstPair, secondPair]
    let iteratorIndex = 0
    const readAtTimestamps = vi.fn((timestamps: Iterable<number>) => {
      const timestampIterator = timestamps[Symbol.iterator]()
      const pair = pairs[iteratorIndex++]
      return (async function* () {
        if (!pair || timestampIterator.next().done) return
        yield pair.sourceSample
      })()
    })
    const media = {
      ready: Promise.resolve(),
      duration: 4,
      durationN: 120n,
      clockwiseRotation: 0,
      videoSamplesAtTimestamps: vi.fn(() => readAtTimestamps),
      videoGetSample: vi.fn(() => null),
      audioBuffersFunc: vi.fn(() => null),
      dispose: vi.fn(async () => {}),
    } as unknown as BunnyMedia
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: 0,
      timelineEndTime: 120,
      clipStartTime: 0,
      clipEndTime: 120,
    })

    expect(runtime.peekVisualFrame(0)).toBeNull()
    await flushMicrotasks(20)
    expect(runtime.peekVisualFrame(0)?.frameNumber).toBe(0)

    runtime.releasePreviewResources()
    expect(firstPair.cachedClose).toHaveBeenCalledOnce()
    expect(runtime.peekVisualFrame(0)).toBeNull()
    await flushMicrotasks(20)
    expect(runtime.peekVisualFrame(0)?.frameNumber).toBe(0)

    await runtime.dispose()
    expect(secondPair.cachedClose).toHaveBeenCalledOnce()
  })
  it('keeps preview and exact audio iterators independent', async () => {
    const audioStarts: number[] = []
    const audioChunk = {
      buffer: {} as AudioBuffer,
      timestamp: 0,
      duration: 100,
    } as WrappedAudioBuffer
    const audioBuffers = vi.fn((startTimestamp = 0) => {
      audioStarts.push(startTimestamp)
      return (async function* () {
        while (true) yield audioChunk
      })()
    })
    const media = {
      ready: Promise.resolve(),
      duration: 100 / 30,
      durationN: 100n,
      clockwiseRotation: 0,
      videoSamplesAtTimestamps: vi.fn(() => null),
      videoGetSample: vi.fn(() => null),
      audioBuffersFunc: vi.fn(() => audioBuffers),
      dispose: vi.fn(async () => {}),
    } as unknown as BunnyMedia
    const runtime = new MediaBunnyTimelineClipRuntime('audio', media, timeRange)
    const previewChunks: WrappedAudioBuffer[] = []

    await runtime.requestAudioFrames(9, (chunk) => {
      previewChunks.push(chunk)
    })
    const exactChunks = await runtime.waitAudioFrames(0)

    expect(audioBuffers).toHaveBeenCalledTimes(2)
    expect(audioStarts[0]).toBeCloseTo(4)
    expect(audioStarts[1]).toBe(0)
    expect(previewChunks).toHaveLength(1)
    expect(exactChunks).toHaveLength(1)

    await runtime.dispose()
  })

  it('keeps audio chunks collected before the iterator reaches EOF', async () => {
    const audioChunks = [
      { buffer: {} as AudioBuffer, timestamp: 0, duration: 1 },
      { buffer: {} as AudioBuffer, timestamp: 1, duration: 1 },
    ] as WrappedAudioBuffer[]
    const audioBuffers = vi.fn(() =>
      (async function* () {
        yield* audioChunks
      })(),
    )
    const media = {
      ready: Promise.resolve(),
      duration: 100 / 30,
      durationN: 100n,
      clockwiseRotation: 0,
      videoSamplesAtTimestamps: vi.fn(() => null),
      videoGetSample: vi.fn(() => null),
      audioBuffersFunc: vi.fn(() => audioBuffers),
      dispose: vi.fn(async () => {}),
    } as unknown as BunnyMedia
    const runtime = new MediaBunnyTimelineClipRuntime('audio', media, timeRange)

    await expect(runtime.waitAudioFrames(9)).resolves.toHaveLength(2)

    const previewChunks: WrappedAudioBuffer[] = []
    await runtime.requestAudioFrames(9, (chunk) => {
      previewChunks.push(chunk)
    })
    expect(previewChunks).toHaveLength(2)

    await runtime.dispose()
  })

  it('resets the preview audio iterator after a backward seek', async () => {
    const audioStarts: number[] = []
    const audioChunk = {
      buffer: {} as AudioBuffer,
      timestamp: 0,
      duration: 100,
    } as WrappedAudioBuffer
    const audioBuffers = vi.fn((startTimestamp = 0) => {
      audioStarts.push(startTimestamp)
      return (async function* () {
        while (true) yield audioChunk
      })()
    })
    const media = {
      ready: Promise.resolve(),
      duration: 100 / 30,
      durationN: 100n,
      clockwiseRotation: 0,
      videoSamplesAtTimestamps: vi.fn(() => null),
      videoGetSample: vi.fn(() => null),
      audioBuffersFunc: vi.fn(() => audioBuffers),
      dispose: vi.fn(async () => {}),
    } as unknown as BunnyMedia
    const runtime = new MediaBunnyTimelineClipRuntime('audio', media, timeRange)

    await runtime.requestAudioFrames(9, () => {})
    await runtime.requestAudioFrames(0, () => {})

    expect(audioBuffers).toHaveBeenCalledTimes(2)
    expect(audioStarts[0]).toBeCloseTo(4)
    expect(audioStarts[1]).toBeCloseTo(1)

    await runtime.dispose()
  })
  it('prepares preview video and audio iterators before playback', async () => {
    const videoPair = createVideoSamplePair()
    const videoReadAtTimestamps = vi.fn((timestamps: Iterable<number>) => {
      const iterator = timestamps[Symbol.iterator]()
      return (async function* () {
        if (!iterator.next().done) yield videoPair.sourceSample
      })()
    })
    const audioChunk = {
      buffer: {} as AudioBuffer,
      timestamp: 0,
      duration: 1,
    } as WrappedAudioBuffer
    const audioBuffers = vi.fn((_startTimestamp = 0) => {
      return (async function* () {
        yield audioChunk
      })()
    })
    const videoGetSample = vi.fn(async (_timestamp: number) => null)
    const media = {
      ready: Promise.resolve(),
      duration: 4,
      durationN: 120n,
      clockwiseRotation: 0,
      videoSamplesAtTimestamps: vi.fn(() => videoReadAtTimestamps),
      videoGetSample: vi.fn(() => videoGetSample),
      audioBuffersFunc: vi.fn(() => audioBuffers),
      dispose: vi.fn(async () => {}),
    } as unknown as BunnyMedia
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: 0,
      timelineEndTime: 120,
      clipStartTime: 0,
      clipEndTime: 120,
    })

    await runtime.prepare()
    expect(media.videoSamplesAtTimestamps).toHaveBeenCalledOnce()
    expect(videoReadAtTimestamps).toHaveBeenCalledOnce()
    expect(media.audioBuffersFunc).toHaveBeenCalledOnce()
    expect(audioBuffers).toHaveBeenCalledOnce()
    expect(media.videoGetSample).toHaveBeenCalledOnce()
    expect(runtime.peekVisualFrame(0)?.frameNumber).toBe(0)

    const scheduledChunks: WrappedAudioBuffer[] = []
    await runtime.requestAudioFrames(0, (chunk) => {
      scheduledChunks.push(chunk)
    })
    expect(scheduledChunks).toHaveLength(1)
    expect(videoReadAtTimestamps).toHaveBeenCalledOnce()

    await runtime.dispose()
  })
  it('replaces the exact reader when the time range changes', async () => {
    const firstPair = createVideoSamplePair()
    const secondPair = createVideoSamplePair()
    const timestamps: number[] = []
    const samples = [firstPair.sourceSample, secondPair.sourceSample]
    let sampleIndex = 0
    const getSample = vi.fn(async (timestamp: number) => {
      timestamps.push(timestamp)
      return samples[sampleIndex++] ?? null
    })
    const media = {
      ready: Promise.resolve(),
      duration: 4,
      durationN: 120n,
      clockwiseRotation: 0,
      videoSamplesAtTimestamps: vi.fn(() => null),
      videoGetSample: vi.fn(() => getSample),
      audioBuffersFunc: vi.fn(() => null),
      dispose: vi.fn(async () => {}),
    } as unknown as BunnyMedia
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: 0,
      timelineEndTime: 120,
      clipStartTime: 0,
      clipEndTime: 120,
    })

    await runtime.waitVisualFrame(2)
    runtime.setTimeRange({
      timelineStartTime: 0,
      timelineEndTime: 120,
      clipStartTime: 30,
      clipEndTime: 120,
    })
    await runtime.waitVisualFrame(2)

    expect(getSample).toHaveBeenCalledTimes(2)
    expect(timestamps[0]).toBeCloseTo(2 / 30)
    expect(timestamps[1]).toBeCloseTo(31.5 / 30)
    expect(firstPair.sourceClose).toHaveBeenCalledOnce()

    await runtime.dispose()
    expect(secondPair.sourceClose).toHaveBeenCalledOnce()
  })
})

import { beforeEach, expect, it, vi } from 'vitest'
import { setupTimelineItemBunny } from '@/core/bunnyUtils/timelineItemSetup'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { setVisualPositionOverlay } from '@/core/property-system/render-state'
import { getResolvedRenderConfig } from '@/core/timelineitem/queries/render'
import { TimelineFrameCaptureSession } from '@/core/utils/timelineFrameCapture'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'

const mocks = vi.hoisted(() => ({
  compileCustomEffects: vi.fn(),
  render: vi.fn(),
  rendererOptions: vi.fn(),
  toBlob: vi.fn(),
  dispose: vi.fn(),
}))

vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: vi.fn() }))
vi.mock('@/core/bunnyUtils/timelineItemSetup', () => ({ setupTimelineItemBunny: vi.fn() }))
vi.mock('@/core/utils/WebGLExportRenderer', () => ({
  WebGLExportRenderer: class {
    constructor(options: unknown) {
      mocks.rendererOptions(options)
    }
    canvas = { toBlob: mocks.toBlob }
    compileCustomEffects = mocks.compileCustomEffects
    render = mocks.render
    dispose = mocks.dispose
  },
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.compileCustomEffects.mockResolvedValue(undefined)
  vi.mocked(setupTimelineItemBunny).mockResolvedValue(undefined)
  mocks.toBlob.mockImplementation((callback: BlobCallback) => callback(new Blob(['frame'])))
})

it('rejects before decoding or writing an image when effect compilation fails', async () => {
  mocks.compileCustomEffects.mockRejectedValue(new Error('shader compile failed'))
  const capture = new TimelineFrameCaptureSession({
    videoWidth: 100,
    videoHeight: 100,
    tracks: [],
    timelineItems: [],
    getMediaItem: () => undefined,
  })

  await expect(capture.captureFrame(0)).rejects.toThrow('shader compile failed')
  expect(mocks.render).not.toHaveBeenCalled()
  expect(mocks.toBlob).not.toHaveBeenCalled()
  expect(mocks.dispose).toHaveBeenCalledOnce()
})

it('fails a visible video frame instead of encoding a blank canvas, but accepts an empty composition', async () => {
  const make = (visible = true) =>
    new TimelineFrameCaptureSession({
      videoWidth: 100,
      videoHeight: 100,
      tracks: [{ id: 'track', isVisible: visible, isMuted: false }],
      timelineItems: [
        {
          id: 'video',
          mediaItemId: 'media',
          mediaType: 'video',
          trackId: 'track',
          timeRange: {
            timelineStartTime: 0,
            timelineEndTime: 60,
            clipStartTime: 0,
            clipEndTime: 60,
          },
          baseRenderConfig: { visual: {} },
          runtime: {},
        } as UnifiedTimelineItemData<'video'>,
      ],
      getMediaItem: () => ({ id: 'media', runtime: {} }) as UnifiedMediaItemData,
    })
  vi.mocked(setupTimelineItemBunny).mockImplementation(async (item) => {
    item.runtime.clipRuntime = {
      capabilities: { visual: true, audio: false, exact: true },
      waitVisualFrame: async () => null,
      dispose: async () => {},
    } as never
  })
  const invalid = make()
  await expect(invalid.captureFrame(0)).rejects.toThrow('frame_unavailable')
  expect(mocks.toBlob).not.toHaveBeenCalled()
  await invalid.dispose()
  const blank = make(false)
  await expect(blank.captureFrame(0)).resolves.toBeInstanceOf(Blob)
  await blank.dispose()
})

// 解码和释放都可能迟到；取消必须及时结束，同时关闭最终返回的视频帧。
it('cancels pending frame decoding and closes a late sample without rendering or persisting it', async () => {
  const gate = deferred<{ state: string; video: { close: () => void } }>()
  const tick = vi.fn().mockReturnValue(gate.promise)
  const close = vi.fn()
  vi.mocked(setupTimelineItemBunny).mockImplementation(async (item) => {
    item.runtime.clipRuntime = {
      capabilities: { visual: true, audio: false, exact: true },
      waitVisualFrame: async () => {
        const result = await tick()
        return result.video
          ? {
              timeRange: item.timeRange,
              frameNumber: 0,
              videoSample: result.video,
              clockwiseRotation: 0,
            }
          : null
      },
      dispose: async () => {},
    } as never
  })
  const controller = new AbortController()
  const capture = new TimelineFrameCaptureSession({
    videoWidth: 100,
    videoHeight: 100,
    signal: controller.signal,
    tracks: [{ id: 'track', isVisible: true, isMuted: false }],
    timelineItems: [
      {
        id: 'video',
        mediaItemId: 'media',
        mediaType: 'video',
        trackId: 'track',
        timeRange: { timelineStartTime: 0, timelineEndTime: 60 },
        baseRenderConfig: { visual: {} },
        runtime: {},
      } as UnifiedTimelineItemData<'video'>,
    ],
    getMediaItem: () => ({ id: 'media', runtime: {} }) as UnifiedMediaItemData,
  })
  const pending = capture.captureFrame(0)
  await vi.waitFor(() => expect(tick).toHaveBeenCalledOnce())
  controller.abort()
  await expect(pending).rejects.toThrow()
  await capture.dispose()
  gate.resolve({ state: 'success', video: { close } })
  await Promise.resolve()
  await Promise.resolve()
  expect(close).toHaveBeenCalledOnce()
  expect(mocks.render).not.toHaveBeenCalled()
  expect(mocks.toBlob).not.toHaveBeenCalled()
})

it('keeps borrowed media resources and metadata from the initial snapshot across later edits', async () => {
  const gate = deferred<void>(),
    close = vi.fn()
  const originalBitmap = { close },
    replacement = { close: vi.fn() }
  const media = {
    id: 'photo',
    name: 'original',
    runtime: { bunny: { imageClip: originalBitmap } },
  } as unknown as UnifiedMediaItemData
  const getMediaItem = vi.fn(() => media)
  const item = {
    id: 'image',
    mediaItemId: 'photo',
    mediaType: 'image',
    trackId: 'track',
    timeRange: { timelineStartTime: 0, timelineEndTime: 60, clipStartTime: 0, clipEndTime: 60 },
    baseRenderConfig: { visual: { x: 10 } },
    runtime: {},
  } as UnifiedTimelineItemData<'image'>
  setVisualPositionOverlay(item, { x: 20 })
  vi.mocked(setupTimelineItemBunny).mockImplementationOnce(async (item, mediaItem) => {
    await gate.promise
    const imageBitmap = mediaItem?.runtime.bunny?.imageClip
    item.runtime.clipRuntime = {
      capabilities: { visual: true, audio: false, exact: true },
      waitVisualFrame: async () => ({
        timeRange: item.timeRange,
        frameNumber: 0,
        imageBitmap,
        clockwiseRotation: 0,
      }),
      dispose: async () => {},
    } as never
  })
  const capture = new TimelineFrameCaptureSession({
    videoWidth: 100,
    videoHeight: 100,
    timelineItems: [item],
    tracks: [{ id: 'track', isVisible: true, isMuted: false }],
    getMediaItem,
  })
  const pending = capture.captureFrame(0)
  setVisualPositionOverlay(item, { x: 30 })
  media.name = 'later edit'
  media.runtime.bunny!.imageClip = replacement as ImageBitmap
  gate.resolve()
  await pending
  const captured = mocks.render.mock.calls[0]![0][0] as UnifiedTimelineItemData<'image'>
  expect(captured.id).toBe(item.id)
  expect(getResolvedRenderConfig(captured).visual.x).toBe(10)
  expect(getResolvedRenderConfig(item).visual.x).toBe(30)
  const options = mocks.rendererOptions.mock.calls[0]![0]
  expect(options.getMediaItem('photo').name).toBe('original')
  expect(options.getMediaItem('photo').runtime.bunny.imageClip).toBe(originalBitmap)
  expect(getMediaItem).toHaveBeenCalledOnce()
  await capture.dispose()
  expect(close).not.toHaveBeenCalled()
})

function effectItem(
  id: string,
  trackId: string,
  start: number,
  end: number,
): CustomEffectTimelineItemData {
  return {
    id,
    itemKind: 'custom-effect',
    effectDirectoryId: `pack-${id}`,
    trackId,
    timelineStatus: 'ready',
    timeRange: { timelineStartTime: start, timelineEndTime: end },
    runtime: { isInitialized: true },
  }
}

const compiledIds = () =>
  (mocks.compileCustomEffects.mock.calls[0]![0] as { id: string }[]).map((item) => item.id)

// 效果包只按「本次截帧命中的帧 ∩ 轨道可见」预编译：范围外或隐藏轨道上的包不参与。
it('precompiles only the effects that hit the captured frames on visible tracks', async () => {
  const capture = new TimelineFrameCaptureSession({
    videoWidth: 100,
    videoHeight: 100,
    timelineItems: [],
    tracks: [
      { id: 'fx', isVisible: true, isMuted: false },
      { id: 'hidden', isVisible: false, isMuted: false },
    ],
    customEffectItems: [
      effectItem('in-range', 'fx', 0, 30),
      effectItem('out-of-range', 'fx', 100, 130),
      effectItem('hidden-track', 'hidden', 0, 30),
    ],
    getMediaItem: () => undefined,
    frameNumbers: [10],
  })

  await capture.captureFrames([10])
  expect(compiledIds()).toEqual(['in-range'])
  await capture.dispose()
})

it('precompiles the union of the captured frames, and everything when the frames are unknown', async () => {
  const make = (frameNumbers?: number[]) =>
    new TimelineFrameCaptureSession({
      videoWidth: 100,
      videoHeight: 100,
      timelineItems: [],
      tracks: [{ id: 'fx', isVisible: true, isMuted: false }],
      customEffectItems: [
        effectItem('first', 'fx', 0, 30),
        effectItem('second', 'fx', 190, 230),
        effectItem('third', 'fx', 400, 430),
      ],
      getMediaItem: () => undefined,
      frameNumbers,
    })

  const union = make([10, 200])
  await union.captureFrames([10, 200])
  expect(compiledIds()).toEqual(['first', 'second'])
  await union.dispose()
  mocks.compileCustomEffects.mockClear()

  const unknown = make()
  await unknown.renderToCanvas(10)
  expect(compiledIds()).toEqual(['first', 'second', 'third'])
  await unknown.dispose()
})

it('validates complete track references only for effects reached by the capture session', async () => {
  mocks.compileCustomEffects.mockImplementation(async (effects: CustomEffectTimelineItemData[]) => {
    for (const item of effects) item.runtime.subjectTrackParamKeys = ['target']
  })
  const stale = effectItem('stale', 'fx', 9, 12)
  stale.effectParams = {
    target: {
      positionSmoothing: 60,
      sizeSmoothing: 70,
      clipId: 'deleted',
      subjectTrackId: 'runner',
    },
  }
  const partial = effectItem('partial', 'fx', 0, 9)
  partial.effectParams = { target: { positionSmoothing: 60, sizeSmoothing: 70, clipId: 'deleted' } }
  const session = new TimelineFrameCaptureSession({
    videoWidth: 100,
    videoHeight: 100,
    timelineItems: [],
    customEffectItems: [stale, partial],
    tracks: [{ id: 'fx', isVisible: true, isMuted: false }],
    getMediaItem: () => undefined,
  })
  await session.renderToCanvas(0)
  await session.renderToCanvas(12)
  await expect(session.renderToCanvas(9)).rejects.toThrow('效果 stale 参数 target')
  expect(mocks.render).toHaveBeenCalledTimes(2)
  expect(mocks.compileCustomEffects).toHaveBeenCalledOnce()
  await session.dispose()
})

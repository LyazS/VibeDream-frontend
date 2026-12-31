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
  // 一次取快照，交付前只看素材是否仍可用。
  expect(getMediaItem).toHaveBeenCalledTimes(2)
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

it('reports independent shutdown failures and releases both clips even if the renderer throws', async () => {
  const cleanup = vi.fn()
  const rendererError = new Error('renderer')
  const clipError = new Error('clip')
  const dispose = vi.fn().mockRejectedValueOnce(clipError).mockResolvedValueOnce(undefined)
  mocks.dispose.mockImplementationOnce(() => {
    throw rendererError
  })
  vi.mocked(setupTimelineItemBunny).mockImplementation(async (item) => {
    item.runtime.clipRuntime = { dispose } as never
  })
  const capture = new TimelineFrameCaptureSession({
    videoWidth: 100,
    videoHeight: 100,
    tracks: [{ id: 'track', isVisible: true, isMuted: false }],
    timelineItems: ['a', 'b'].map(
      (id) =>
        ({
          id,
          mediaItemId: 'media',
          mediaType: 'video',
          trackId: 'track',
          timeRange: { timelineStartTime: 0, timelineEndTime: 60 },
          baseRenderConfig: { visual: {} },
          runtime: {},
        }) as UnifiedTimelineItemData<'video'>,
    ),
    getMediaItem: () => ({ id: 'media', runtime: {} }) as UnifiedMediaItemData,
    onCleanupError: cleanup,
  })
  await capture.initialize()
  const canvas = capture.getCanvas()
  await capture.dispose()
  await capture.dispose()
  expect(canvas.width).toBe(0)
  expect(mocks.dispose).toHaveBeenCalledOnce()
  expect(dispose).toHaveBeenCalledTimes(2)
  expect(cleanup.mock.calls).toEqual([[rendererError], [clipError]])
})

it('prepares visible slot sources at renderer fps and adds only newly hit clips when jumping', async () => {
  const media = new Map(
    ['slot', 'later', 'hidden'].map((id) => [
      id,
      {
        id,
        runtime: { bunny: { imageClip: undefined as object | undefined } },
      },
    ]),
  )
  const item = (id: string, start: number, end: number) =>
    ({
      id,
      mediaItemId: id,
      mediaType: 'image',
      trackId: id === 'hidden' ? 'hidden' : 'v',
      timeRange: {
        timelineStartTime: start,
        timelineEndTime: end,
        clipStartTime: 0,
        clipEndTime: end - start,
      },
      baseRenderConfig: { visual: { x: 3000 } },
      runtime: {},
    }) as UnifiedTimelineItemData<'image'>
  const effect = effectItem('fx', 'v', 30, 31)
  effect.effectParams = { source: 'slot', other: 'later' }
  const prepareMedia = vi.fn(async (id: string, signal: AbortSignal) => {
    signal.throwIfAborted()
    media.get(id)!.runtime.bunny.imageClip = {}
  })
  const dispose = vi.fn()
  vi.mocked(setupTimelineItemBunny).mockImplementation(async (item, asset) => {
    expect(asset?.runtime.bunny?.imageClip).toBeDefined()
    item.runtime.clipRuntime = {
      capabilities: { visual: true },
      waitVisualFrame: async (frameNumber: number) => ({ frameNumber }),
      dispose,
    } as never
  })
  const capture = new TimelineFrameCaptureSession({
    videoWidth: 100,
    videoHeight: 100,
    frameRate: 24,
    frameNumbers: [24],
    timelineItems: [item('slot', 30, 31), item('later', 31, 40), item('hidden', 0, 40)],
    customEffectItems: [effect],
    tracks: [
      { id: 'v', isVisible: true, isMuted: false },
      { id: 'hidden', isVisible: false, isMuted: false },
    ],
    getMediaItem: (id) => media.get(id) as unknown as UnifiedMediaItemData,
    prepareMedia,
  })
  try {
    await capture.renderToCanvas(24)
    expect(prepareMedia).toHaveBeenCalledExactlyOnceWith('slot', expect.any(AbortSignal))
    const [clips, frame, frames, effects] = mocks.render.mock.calls[0]!
    expect(clips).toHaveLength(3)
    expect(frame).toBe(30)
    expect([...frames.keys()]).toEqual(['slot'])
    expect(effects[0].effectParams).toEqual(effect.effectParams)
    await capture.captureFrame(25)
    expect(prepareMedia.mock.calls.map(([id]) => id)).toEqual(['slot', 'later'])
    await capture.renderToCanvas(24)
    expect(setupTimelineItemBunny).toHaveBeenCalledTimes(2)
  } finally {
    await capture.dispose()
  }
  expect(dispose).toHaveBeenCalledTimes(2)
})

it.each([
  'relink',
  'deleted',
  'missing',
  'cancel',
  'edit',
  'removedDuringRender',
  'lostDuringRender',
] as const)(
  'uses the latest decoder for the original media ID and preserves the captured layout (%s)',
  async (change) => {
    const controller = new AbortController()
    const track = { id: 'v', isVisible: true, isMuted: false }
    const item = {
      id: 'clip',
      trackId: track.id,
      mediaType: 'image',
      mediaItemId: 'photo',
      timeRange: { timelineStartTime: 10, timelineEndTime: 30, clipStartTime: 0, clipEndTime: 20 },
      baseRenderConfig: { visual: { x: 10 } },
      runtime: {},
    } as UnifiedTimelineItemData<'image'>
    const effect = effectItem('fx', track.id, 10, 30)
    effect.effectParams = { mix: 0.1 }
    const bitmap = { close: vi.fn() }
    let asset = {
      id: item.mediaItemId,
      source: {},
      mediaStatus: change === 'missing' ? 'missing' : 'pending',
      runtime: { bunny: { imageClip: undefined as object | undefined } },
    }
    let deleted = false
    const borrowed = change === 'removedDuringRender' || change === 'lostDuringRender'
    if (borrowed) {
      asset.mediaStatus = 'ready'
      asset.runtime.bunny.imageClip = bitmap
    }
    const prepareMedia = vi.fn(async (id: string, signal: AbortSignal) => {
      expect(id).toBe('photo')
      expect(signal.aborted).toBe(false)
      if (change === 'deleted') deleted = true
      if (change === 'relink')
        asset = { ...asset, source: {}, runtime: { bunny: { imageClip: undefined } } }
      if (change === 'cancel') controller.abort()
      if (change === 'edit') {
        effect.effectParams!.mix = 0.7
        track.isVisible = false
        item.baseRenderConfig.visual.x = 80
      }
      asset.runtime.bunny.imageClip = bitmap
    })
    vi.mocked(setupTimelineItemBunny).mockImplementation(async (clone, prepared) => {
      expect(prepared?.runtime.bunny?.imageClip).toBe(bitmap)
      clone.runtime.clipRuntime = {
        capabilities: { visual: true },
        waitVisualFrame: async () => ({ imageBitmap: bitmap }),
        dispose: vi.fn(),
      } as never
    })
    const capture = new TimelineFrameCaptureSession({
      timelineItems: [item],
      customEffectItems: [effect],
      tracks: [track],
      frameNumbers: [9],
      videoWidth: 100,
      videoHeight: 100,
      getMediaItem: () => (deleted ? undefined : (asset as unknown as UnifiedMediaItemData)),
      prepareMedia,
      signal: controller.signal,
    })
    try {
      await capture.renderToCanvas(9)
      expect(prepareMedia).not.toHaveBeenCalled()
      mocks.render.mockClear()
      if (borrowed) {
        mocks.render.mockImplementationOnce(async () => {
          if (change === 'removedDuringRender') deleted = true
          else asset.mediaStatus = 'missing'
        })
        await expect(capture.captureFrame(10)).rejects.toMatchObject({ code: 'not_ready' })
        expect(mocks.render).toHaveBeenCalledOnce()
        expect(mocks.toBlob).not.toHaveBeenCalled()
        expect(prepareMedia).not.toHaveBeenCalled()
        return
      }
      const rendering = capture.renderToCanvas(10)
      if (change === 'edit' || change === 'relink') {
        await rendering
        const [clips, , frames, effects] = mocks.render.mock.calls[0]!
        expect(clips[0].baseRenderConfig.visual.x).toBe(10)
        expect(effects[0].effectParams).toEqual({ mix: 0.1 })
        expect(frames.get('clip').imageBitmap).toBe(bitmap)
      } else {
        if (change === 'cancel')
          await expect(rendering).rejects.toMatchObject({ name: 'AbortError' })
        else
          await expect(rendering).rejects.toMatchObject({
            code: 'not_ready',
          })
        expect(mocks.render).not.toHaveBeenCalled()
        expect(setupTimelineItemBunny).not.toHaveBeenCalled()
      }
      expect(prepareMedia).toHaveBeenCalledTimes(change === 'missing' ? 0 : 1)
    } finally {
      await capture.dispose()
    }
    expect(bitmap.close).not.toHaveBeenCalled()
  },
)

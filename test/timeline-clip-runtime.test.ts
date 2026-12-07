import { expect, it } from 'vitest'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { MediaBunnyTimelineClipRuntime } from '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
import type { UnifiedTimeRange } from '@/core/types/timeRange'

/** 预览路径只需要 sample 的 toVideoFrame / clone / close 三项能力。 */
function createSample() {
  const videoFrame = {
    displayWidth: 640,
    displayHeight: 360,
    close: () => {},
  } as unknown as VideoFrame

  return {
    toVideoFrame: () => videoFrame,
    close: () => {},
    clone: () => createSample(),
  }
}

/** 记录预览路径真正解码过的帧号，用于断言预热有没有抢占播放头。 */
function createFakeMedia(durationN: number) {
  const decodedFrames: number[] = []
  const media = {
    ready: Promise.resolve(),
    durationN: BigInt(durationN),
    clockwiseRotation: 0,
    videoSamplesAtTimestamps() {
      return async function* (timestamps: Iterable<number>) {
        for (const timestamp of timestamps) {
          decodedFrames.push(Math.round(timestamp * RENDERER_FPS))
          yield createSample()
        }
      }
    },
    audioBuffersFunc() {
      return async function* () {
        // 本用例只关心视觉帧预热
      }
    },
    videoGetSample() {
      return async () => null
    },
  }

  return { media: media as unknown as BunnyMedia, decodedFrames }
}

const TIME_RANGE: UnifiedTimeRange = {
  timelineStartTime: 0,
  timelineEndTime: 300,
  clipStartTime: 0,
  clipEndTime: 300,
}

function createRuntime() {
  const { media, decodedFrames } = createFakeMedia(300)
  return {
    runtime: new MediaBunnyTimelineClipRuntime('video', media, TIME_RANGE),
    decodedFrames,
  }
}

/** 预览读取只在后台任务里推进，用微任务排空等它把目标帧写进缓存。 */
async function settlePreview(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

it('keeps the playhead preview frame when prepare() runs for the current clip', async () => {
  const { runtime, decodedFrames } = createRuntime()

  expect(runtime.peekVisualFrame(120)).toBeNull()
  await settlePreview()
  expect(runtime.peekVisualFrame(120)?.frameNumber).toBe(120)

  decodedFrames.length = 0
  await runtime.prepare()

  // 起播时 prepare() 不能用片段首帧覆盖播放头的预览帧，否则画面会跳回片段开头。
  expect(decodedFrames).toEqual([])
  expect(runtime.peekVisualFrame(120)?.frameNumber).toBe(120)

  await runtime.dispose()
})

it('still warms the clip start frame before the playhead reaches the clip', async () => {
  const { runtime, decodedFrames } = createRuntime()

  await runtime.prepare()

  expect(decodedFrames).toEqual([0])
  expect(runtime.peekVisualFrame(0)?.frameNumber).toBe(0)

  await runtime.dispose()
})

it('keeps the displayed frame while the decoder catches up after a seek', async () => {
  const { runtime } = createRuntime()

  expect(runtime.peekVisualFrame(30)).toBeNull()
  await settlePreview()
  expect(runtime.peekVisualFrame(30)?.frameNumber).toBe(30)

  runtime.releasePreviewResources({ keepVisualFrame: true })

  // 定位到 60 的过程中继续返回上一张上屏帧，渲染层不会因此出现空帧。
  expect(runtime.peekVisualFrame(60)?.frameNumber).toBe(30)
  await settlePreview()
  expect(runtime.peekVisualFrame(60)?.frameNumber).toBe(60)

  await runtime.dispose()
})

it('drops the displayed frame when preview resources are released for good', async () => {
  const { runtime } = createRuntime()

  expect(runtime.peekVisualFrame(30)).toBeNull()
  await settlePreview()
  expect(runtime.peekVisualFrame(30)?.frameNumber).toBe(30)

  runtime.releasePreviewResources()

  expect(runtime.peekVisualFrame(60)).toBeNull()

  await runtime.dispose()
})

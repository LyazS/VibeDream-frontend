import { decodeBatch, sampleBatchSize } from '../videoSamples'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { assertMaskSample, sampleTime } from '@/core/segmentation/frames'
import type { TrackSource } from './track'

export function drawUpright(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  source: TrackSource,
  frame: VideoFrame,
) {
  const { width, height, rotation } = source
  if (!rotation) return ctx.drawImage(frame, 0, 0, width, height)
  const w = rotation % 180 ? height : width
  const h = rotation % 180 ? width : height
  ctx.save()
  try {
    ctx.translate(width / 2, height / 2)
    ctx.rotate((rotation * Math.PI) / 180)
    ctx.drawImage(frame, -w / 2, -h / 2, w, h)
  } finally {
    ctx.restore()
  }
}

/** 从 start 起按步长采样，last 是包含端点的边界。帧仅借用到下一次迭代。
 * 反向读取时每批按正序解码，倒序交付，只暂存有限数量的 VideoFrame。 */
export async function* readFrames(
  media: BunnyMedia,
  source: TrackSource,
  start: number,
  last: number,
  signal: AbortSignal,
  step = 1,
) {
  signal.throwIfAborted()
  if (!Number.isSafeInteger(step) || step <= 0) throw new RangeError('帧步长必须为正整数')
  const reverse = start > last
  const stride = reverse ? -step : step
  const budget = Math.floor((48 * 1024 * 1024) / (source.width * source.height * 4))
  const size = reverse ? Math.max(1, Math.min(12, budget)) : sampleBatchSize
  const length = Math.floor(Math.abs(last - start) / step) + 1
  if (
    media.width !== source.width ||
    media.height !== source.height ||
    media.clockwiseRotation !== source.rotation
  )
    throw Error('视频方向或尺寸变化')
  const decode = media.videoSamplesAtTimestamps()
  if (!decode) throw Error('视频轨道不可用')
  const pending: { index: number; image: VideoFrame }[] = []
  try {
    for (let offset = 0; offset < length; offset += size) {
      const batch = Array.from(
        { length: Math.min(size, length - offset) },
        (_, i) => start + stride * (offset + i),
      )
      if (reverse) batch.reverse()
      const times = batch.map((index) => sampleTime(index, media.isWriterVideo))
      for await (const { offset: i, sample } of decodeBatch(decode, times, signal)) {
        signal.throwIfAborted()
        if (!sample) throw Error('缺少视频帧')
        const index = batch[i]!
        if (media.gray8) assertMaskSample(sample, index)
        const image = sample.toVideoFrame()
        if (reverse) pending.push({ index, image })
        else {
          try {
            yield { index, image }
          } finally {
            image.close()
          }
        }
      }
      while (pending.length) {
        signal.throwIfAborted()
        const frame = pending.pop()!
        try {
          yield frame
        } finally {
          frame.image.close()
        }
      }
    }
  } finally {
    for (const frame of pending) frame.image.close()
  }
}

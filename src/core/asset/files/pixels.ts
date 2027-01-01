import { abortable } from '@/core/utils/abortable'
import { readLumaPlane, sampleTime, assertMaskSample } from '@/core/segmentation/frames'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import { EncoderProbes } from './encoderProbes'
import { AssetFileError, checkBudget } from './errors'

export interface Pixels {
  width: number
  height: number
  layout: 'rgba8' | 'gray8'
  data: Uint8Array | Uint8ClampedArray
}

export function pixelCount(width: number, height: number) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
    throw new AssetFileError('input_mismatch', '宽高必须为正整数')
  checkBudget(width * height, 40_000_000)
  return width * height
}

export function rgba(frame: Pixels, available: number) {
  const { width, height, layout, data } = frame
  const count = pixelCount(width, height)
  if (
    !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
    (layout !== 'rgba8' && layout !== 'gray8') ||
    data.length !== count * (layout === 'rgba8' ? 4 : 1)
  )
    throw new AssetFileError('input_mismatch', '需要完整的 RGBA8 或 Gray8 画面')
  checkBudget(data.byteLength + count * 12, available)
  if (layout === 'rgba8') return new Uint8ClampedArray(data)
  const result = new Uint8ClampedArray(count * 4)
  for (let i = 0; i < count; i++) {
    result[4 * i] = result[4 * i + 1] = result[4 * i + 2] = data[i]!
    result[4 * i + 3] = 255
  }
  return result
}

async function probeImage(Canvas: typeof OffscreenCanvas, type: string) {
  const canvas = new Canvas(1, 1)
  try {
    if (!canvas.getContext('2d')) throw new Error('无法创建探测画布')
    return (await canvas.convertToBlob({ type })).type === type
  } finally {
    canvas.width = canvas.height = 0
  }
}

const probes = new EncoderProbes(probeImage)
export function supportsImage(type: string, signal?: AbortSignal) {
  return probes.supports(globalThis.OffscreenCanvas, type, signal)
}

export async function encodeImage(
  frame: Pixels,
  type: string,
  available: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const data = rgba(frame, available)
  if (typeof OffscreenCanvas === 'undefined')
    throw new AssetFileError('encoder_unavailable', '缺少图片编码器')
  const canvas = new OffscreenCanvas(frame.width, frame.height)
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new AssetFileError('encoder_unavailable', '无法创建图像画布')
    ctx.putImageData(new ImageData(data, frame.width, frame.height), 0, 0)
    let blob: Blob
    try {
      blob = await abortable(canvas.convertToBlob({ type, quality: 0.96 }), signal)
      if (blob.type !== type) throw new AssetFileError('encoder_unavailable', '不支持目标图片编码')
    } catch (error) {
      if (!signal?.aborted) probes.invalidate(type)
      throw error
    }
    checkBudget(data.byteLength * 3 + frame.data.byteLength + blob.size, available)
    return blob
  } finally {
    canvas.width = canvas.height = 0
  }
}

export async function readFrame(
  media: UnifiedMediaItemData,
  index: number,
  available: number,
  pixelFormat?: 'gray8',
  signal?: AbortSignal,
): Promise<Pixels> {
  signal?.throwIfAborted()
  const bunny = media.runtime.bunny
  const { imageClip, bunnyMedia, originalWidth: width, originalHeight: height } = bunny ?? {}
  if (!width || !height || media.mediaStatus !== 'ready')
    throw new AssetFileError('not_ready', '媒体尚未就绪')
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    (imageClip ? index !== 0 : index >= (media.duration ?? 0))
  )
    throw new AssetFileError('time_out_of_range', '帧序号越界')
  checkBudget(pixelCount(width, height) * 12, available)
  if (pixelFormat && imageClip)
    throw new AssetFileError('input_mismatch', '只有视频支持原始 Y 平面')
  const pending = imageClip
    ? null
    : bunnyMedia?.videoGetSample()?.(sampleTime(index, bunnyMedia.isWriterVideo))
  const sample = pending ? await abortable(pending, signal, (late) => late?.close()) : null
  try {
    signal?.throwIfAborted()
    if (!imageClip && !sample) throw new AssetFileError('not_ready', '无法解码视频帧')
    if (pixelFormat === 'gray8' && sample) {
      if (bunnyMedia?.isWriterVideo) assertMaskSample(sample, index)
      const frame = sample.toVideoFrame()
      try {
        const plane = await readLumaPlane(frame, signal)
        if (plane.width !== width || plane.height !== height || bunnyMedia?.clockwiseRotation)
          throw new AssetFileError('unsupported_format', '原始 Y 平面要求未旋转的原尺寸视频')
        // 去掉共享缓冲区中的色度数据，跨 Worker 只复制并计量实际像素。
        return { width, height, layout: 'gray8', data: plane.alpha.slice() }
      } finally {
        frame.close()
      }
    }
    const canvas = new OffscreenCanvas(width, height)
    try {
      const ctx = canvas.getContext('2d')!
      if (imageClip) ctx.drawImage(imageClip, 0, 0)
      else sample!.draw(ctx, 0, 0, width, height)
      return { width, height, layout: 'rgba8', data: ctx.getImageData(0, 0, width, height).data }
    } finally {
      canvas.width = canvas.height = 0
    }
  } finally {
    sample?.close()
  }
}

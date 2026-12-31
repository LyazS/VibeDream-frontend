import type { UnifiedTimeRange } from '@/core/types/timeRange'
import type { VideoSample } from 'mediabunny'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import { abortable } from '@/core/utils/abortable'

export interface MaskPlane {
  width: number
  height: number
  alpha: Uint8Array
}

export function sourceFrameAt(range: Readonly<UnifiedTimeRange>, t: number) {
  const { timelineStartTime, timelineEndTime, clipStartTime, clipEndTime } = range
  return (
    clipStartTime +
    Math.floor(
      ((t - timelineStartTime) * (clipEndTime - clipStartTime)) /
        (timelineEndTime - timelineStartTime),
    )
  )
}

/** WebM 以毫秒记录时间，向上舍入时按帧起点查询会取到上一帧。 */
export function sampleTime(frame: number, midpoint: boolean) {
  return (frame + (midpoint ? 0.5 : 0)) / RENDERER_FPS
}

export function assertMaskSample(
  sample: VideoSample | null,
  index: number,
): asserts sample is VideoSample {
  if (!sample || Math.round(sample.timestamp * RENDERER_FPS) !== index) {
    throw new Error(`蒙版第 ${index} 帧缺失或时间戳错误`)
  }
}

export async function readMaskPlane(frame: VideoFrame, signal?: AbortSignal): Promise<MaskPlane> {
  if (frame.colorSpace.fullRange !== false) throw new Error('蒙版色彩范围错误')
  return readLumaPlane(frame, signal)
}

/** 原样读取 8 位亮度，普通视频可使用全范围或有限范围。 */
export async function readLumaPlane(frame: VideoFrame, signal?: AbortSignal): Promise<MaskPlane> {
  signal?.throwIfAborted()
  if (frame.format !== 'I420' && frame.format !== 'NV12') throw new Error('不支持的亮度平面格式')
  const rect = frame.visibleRect
  if (!rect || rect.width !== frame.displayWidth || rect.height !== frame.displayHeight) {
    throw new Error('蒙版显示区域错误')
  }
  const { width, height } = rect
  const bytes = new Uint8Array(frame.allocationSize({ rect }))
  const [y] = await abortable(frame.copyTo(bytes, { rect }), signal)
  signal?.throwIfAborted()
  if (!y || y.stride < width || y.offset + (height - 1) * y.stride + width > bytes.length) {
    throw new Error('蒙版 Y 平面布局错误')
  }
  // 原地压紧，切掉行尾对齐字节，不做 YUV 色阶转换。
  if (y.offset || y.stride !== width) {
    for (let row = 0; row < height; row++) {
      const start = y.offset + row * y.stride
      bytes.copyWithin(row * width, start, start + width)
    }
  }
  return { width, height, alpha: bytes.subarray(0, width * height) }
}

export async function decodeMaskSample(
  sample: VideoSample | null,
  index: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  assertMaskSample(sample, index)
  const frame = sample.toVideoFrame()
  try {
    return await readMaskPlane(frame, signal)
  } finally {
    frame.close()
  }
}

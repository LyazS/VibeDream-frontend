import {
  BlobSource,
  BufferTarget,
  EncodedPacketSink,
  Input,
  Output,
  Quality,
  StreamTarget,
  VideoSample,
  VideoSampleSink,
  VideoSampleSource,
  WEBM,
  WebMOutputFormat,
} from 'mediabunny'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import type { StreamProducer } from '@/core/filesystem/interfaces/IFileSystemAdapter'
import { decodeMaskSample, sampleTime } from './frames'

export interface MaskDimensions {
  width: number
  height: number
  count: number
}
export type MaskWriteProgress =
  | { stage: 'encode' | 'finalize'; done: number; total: number }
  | { stage: 'draft' | 'check' | 'publish' | 'commit' }
export type ReportMaskWrite = (progress: MaskWriteProgress) => void

export type AlphaFrames = AsyncIterable<Uint8Array> | Iterable<Uint8Array>
type Acceleration = 'no-preference' | 'prefer-software'

function timeUs(i: number) {
  return Math.round((i * 1_000_000) / RENDERER_FPS)
}

export function maskEncoding(hardwareAcceleration: Acceleration) {
  return {
    codec: 'vp9',
    quality: new Quality({ quantizer: 0 }),
    latencyMode: 'quality',
    keyFrameInterval: 0.5,
    hardwareAcceleration,
  } as const
}

/** 复用 I420 暂存区。VideoFrame 在构造时复制像素，后续帧只需覆盖 Y 平面。 */
export function createMaskSampler(width: number, height: number) {
  const size = width * height
  const data = new Uint8Array(size + 2 * Math.ceil(width / 2) * Math.ceil(height / 2))
  data.fill(128, size)
  return (alpha: Uint8Array | Uint8ClampedArray, index: number) => {
    if (alpha.length !== size) throw new Error('蒙版像素数错误')
    data.set(alpha)
    const timestamp = timeUs(index)
    return new VideoSample(
      new VideoFrame(data, {
        format: 'I420',
        codedWidth: width,
        codedHeight: height,
        timestamp,
        duration: timeUs(index + 1) - timestamp,
        colorSpace: { matrix: 'bt709', primaries: 'bt709', transfer: 'bt709', fullRange: false },
      }),
    )
  }
}

async function encode(
  target: BufferTarget | StreamTarget,
  { width, height, count }: MaskDimensions,
  frames: AlphaFrames,
  hardwareAcceleration: Acceleration,
  signal?: AbortSignal,
  allowPartial = false,
  report?: ReportMaskWrite,
) {
  if (![width, height, count].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new Error('蒙版尺寸或帧数无效')
  const source = new VideoSampleSource(maskEncoding(hardwareAcceleration))
  const output = new Output({ format: new WebMOutputFormat(), target })
  // 显式写入 WebM DefaultDuration，否则末帧没有时长，单帧图片会被判为空片段。
  output.addVideoTrack(source, { frameRate: RENDERER_FPS })
  const sampleAt = createMaskSampler(width, height)
  let index = 0
  await output.start()
  try {
    for await (const alpha of frames) {
      signal?.throwIfAborted()
      if (index >= count) throw new Error('蒙版帧数或像素数错误')
      const sample = sampleAt(alpha, index++)
      try {
        await source.add(sample)
        report?.({ stage: 'encode', done: index, total: count })
      } finally {
        sample.close()
      }
    }
    signal?.throwIfAborted()
    if (!index || (!allowPartial && index !== count)) throw new Error('蒙版帧数不足')
    // 提前停止时只封装实际生成的连续帧。
    report?.({ stage: 'finalize', done: index, total: index })
    await output.finalize()
    return index
  } catch (error) {
    await output.cancel().catch(() => {})
    throw error
  }
}

async function getMaskTrack(input: Input, { width, height }: MaskDimensions) {
  const track = await input.getPrimaryVideoTrack()
  if (
    !track ||
    (await input.getTracks()).length !== 1 ||
    (await track.getCodec()) !== 'vp9' ||
    (await track.getRotation()) !== 0 ||
    (await track.getDisplayWidth()) !== width ||
    (await track.getDisplayHeight()) !== height
  ) {
    throw new Error('蒙版视频轨道或尺寸错误')
  }
  return track
}

/** 正式保存时按包头核对 30 fps 帧序和数量，只试读首帧。 */
export async function checkMaskWebM(blob: Blob, dimensions: MaskDimensions, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const input = new Input({ source: new BlobSource(blob), formats: [WEBM] })
  try {
    const track = await getMaskTrack(input, dimensions)
    const packets = new EncodedPacketSink(track)
    let index = 0
    for await (const packet of packets.packets(undefined, undefined, { metadataOnly: true })) {
      signal?.throwIfAborted()
      if (!packet.byteLength || Math.round(packet.timestamp * RENDERER_FPS) !== index)
        throw new Error('蒙版视频帧缺失或时间戳错误')
      if (++index > dimensions.count) throw new Error('蒙版帧数过多')
    }
    signal?.throwIfAborted()
    if (!index || index !== dimensions.count) throw new Error('蒙版帧数不足')
    const sample = await new VideoSampleSink(track).getSample(sampleTime(0, true))
    try {
      signal?.throwIfAborted()
      const plane = await decodeMaskSample(sample, 0)
      if (plane.width !== dimensions.width || plane.height !== dimensions.height)
        throw new Error('蒙版帧尺寸错误')
    } finally {
      sample?.close()
    }
  } finally {
    input.dispose()
  }
}

async function probeCodec(): Promise<Acceleration> {
  const width = 64,
    height = 64,
    count = 3
  const frames = [
    Uint8Array.from({ length: width * height }, (_, i) => i % 256),
    Uint8Array.from({ length: width * height }, (_, i) => (i % 3 === 0 ? 255 : 0)),
    new Uint8Array(width * height),
  ]
  for (const mode of ['no-preference', 'prefer-software'] as const) {
    try {
      const target = new BufferTarget()
      const dimensions = { width, height, count }
      await encode(target, dimensions, frames, mode)
      const input = new Input({
        source: new BlobSource(new Blob([target.buffer!])),
        formats: [WEBM],
      })
      try {
        const track = await getMaskTrack(input, dimensions)
        let index = 0
        for await (const sample of new VideoSampleSink(track).samples()) {
          try {
            const plane = await decodeMaskSample(sample, index)
            const expected = frames[index++]
            if (
              !expected ||
              plane.width !== width ||
              plane.height !== height ||
              expected.some((value, i) => plane.alpha[i] !== value)
            )
              throw new Error('蒙版编码器无损自测失败')
          } finally {
            sample.close()
          }
        }
        if (index !== count) throw new Error('蒙版编码器自测帧数错误')
        return mode
      } finally {
        input.dispose()
      }
    } catch (error) {
      if (mode === 'prefer-software')
        throw new Error('当前环境无法保存无损 VP9 蒙版', { cause: error })
    }
  }
  throw new Error('无法选择蒙版编码器')
}

let probe: Promise<Acceleration> | undefined

export function probeMaskCodec() {
  return (probe ??= probeCodec().catch((error) => {
    probe = undefined
    throw error
  }))
}

export async function encodeMaskWebM(
  write: Parameters<StreamProducer>[0],
  dimensions: MaskDimensions,
  frames: AlphaFrames,
  signal?: AbortSignal,
  allowPartial = false,
  report?: ReportMaskWrite,
) {
  signal?.throwIfAborted()
  const mode = await probeMaskCodec()
  signal?.throwIfAborted()
  const target = new StreamTarget(
    new WritableStream({
      write(chunk) {
        signal?.throwIfAborted()
        return write(chunk.position, chunk.data)
      },
    }),
  )
  return encode(target, dimensions, frames, mode, signal, allowPartial, report)
}

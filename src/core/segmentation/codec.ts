import {
  BlobSource,
  BufferTarget,
  Input,
  Output,
  Quality,
  VideoSample,
  VideoSampleSink,
  WEBM,
  WebMOutputFormat,
} from 'mediabunny'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import { createVideoTrack } from '@/core/mediabunny/videoTrack'
import { abortable } from '@/core/utils/abortable'
import { decodeMaskSample } from './frames'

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

const width = 64,
  height = 64

async function getMaskTrack(input: Input, signal: AbortSignal) {
  const track = await abortable(input.getPrimaryVideoTrack(), signal)
  if (
    !track ||
    (await abortable(input.getTracks(), signal)).length !== 1 ||
    (await abortable(track.getCodec(), signal)) !== 'vp9' ||
    (await abortable(track.getRotation(), signal)) !== 0 ||
    (await abortable(track.getDisplayWidth(), signal)) !== width ||
    (await abortable(track.getDisplayHeight(), signal)) !== height
  ) {
    throw new Error('蒙版视频轨道或尺寸错误')
  }
  return track
}

async function verifyProbe(
  input: Input,
  frames: Uint8Array[],
  signal: AbortSignal,
  reportCleanupError: (error: unknown) => void,
) {
  const track = await getMaskTrack(input, signal)
  signal.throwIfAborted()
  const samples = new VideoSampleSink(track).samples()
  let index = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const next = await abortable(samples.next(), signal, (late) => {
        if (!late.done) late.value.close()
      })
      if (next.done) break
      const sample = next.value
      try {
        const plane = await decodeMaskSample(sample, index, signal)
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
    if (index !== frames.length) throw new Error('蒙版编码器自测帧数错误')
  } finally {
    const closing = samples.return(undefined)
    if (signal.aborted) void closing.catch(reportCleanupError)
    else await abortable(closing, signal)
  }
}

// 只缓存成功结果。未完成的自检和其中的帧、编码器属于发起它的执行。
let supportedMode: Acceleration | undefined

export async function probeMaskCodec(
  signal: AbortSignal,
  reportCleanupError: (error: unknown) => void,
): Promise<Acceleration> {
  signal.throwIfAborted()
  if (supportedMode) return supportedMode
  const frames = [
    Uint8Array.from({ length: width * height }, (_, i) => i % 256),
    Uint8Array.from({ length: width * height }, (_, i) => (i % 3 === 0 ? 255 : 0)),
    new Uint8Array(width * height),
  ]
  for (const mode of ['no-preference', 'prefer-software'] as const) {
    try {
      const target = new BufferTarget()
      const output = new Output({ format: new WebMOutputFormat(), target })
      const track = createVideoTrack(maskEncoding(mode), signal, reportCleanupError)
      output.addVideoTrack(track.source, { frameRate: RENDERER_FPS })
      const sampleAt = createMaskSampler(width, height)
      await track.encode(output, async () => {
        for (const [i, alpha] of frames.entries()) {
          signal.throwIfAborted()
          await track.add(sampleAt(alpha, i))
        }
      })
      signal.throwIfAborted()
      const input = new Input({
        source: new BlobSource(new Blob([target.buffer!])),
        formats: [WEBM],
      })
      try {
        await verifyProbe(input, frames, signal, reportCleanupError)
      } finally {
        input.dispose()
      }
      signal.throwIfAborted()
      supportedMode = mode
      return mode
    } catch (error) {
      signal.throwIfAborted()
      if (mode === 'prefer-software')
        throw new Error('当前环境无法保存无损 VP9 蒙版', { cause: error })
    }
  }
  throw new Error('无法选择蒙版编码器')
}

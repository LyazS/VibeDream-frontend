import type { AudioSample } from 'mediabunny'

// 始终用整数采样点对齐原素材时间，限制单个解码包或空洞的工作内存。
const BLOCK_FRAMES = 16384

interface AudioBlock {
  sample: AudioSample | null
  frameOffset: number
  frameCount: number
  elapsed: number
}

export async function* alignedSamples(
  samples: AsyncIterable<AudioSample>,
  sampleRate: number,
  startSeconds: number,
  stopSeconds: number,
): AsyncGenerator<AudioBlock> {
  const start = Math.round(startSeconds * sampleRate)
  const stop = Math.round(stopSeconds * sampleRate)
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stop) || start < 0 || stop <= start) {
    throw new Error('音频采样范围无效')
  }
  let cursor = start

  function* blocks(until: number, sample: AudioSample | null, origin = 0): Generator<AudioBlock> {
    while (cursor < until) {
      const frameOffset = sample ? cursor - origin : 0
      const frameCount = Math.min(BLOCK_FRAMES, until - cursor)
      cursor += frameCount
      yield { sample, frameOffset, frameCount, elapsed: (cursor - start) / sampleRate }
    }
  }

  for await (const sample of samples) {
    try {
      const origin = Math.round(sample.timestamp * sampleRate)
      if (!Number.isSafeInteger(origin) || sample.sampleRate !== sampleRate) {
        throw new Error('音频采样率或时间戳无效')
      }
      const end = Math.min(stop, origin + sample.numberOfFrames)
      if (origin >= stop || end <= cursor || !sample.numberOfFrames) continue
      // 延迟起音和包间缺口补静音。重叠处只消费尚未交付的部分。
      yield* blocks(origin, null)
      yield* blocks(end, sample, origin)
      if (cursor === stop) break
    } finally {
      sample.close()
    }
  }
  // 区间完全没有音频时不合成整段静音，交由调用方处理空结果。
  if (cursor > start) yield* blocks(stop, null)
}

function readPlane({ sample, frameCount, frameOffset }: AudioBlock, planeIndex: number) {
  const output = new Float32Array(frameCount)
  sample?.copyTo(output, { format: 'f32-planar', planeIndex, frameOffset, frameCount })
  return output
}

export function readMono(block: AudioBlock) {
  const channels = block.sample?.numberOfChannels ?? 1
  const mono = readPlane(block, 0)
  if (channels === 1) return mono
  for (let channel = 1; channel < channels; channel++) {
    const data = readPlane(block, channel)
    for (let index = 0; index < mono.length; index++) mono[index] = mono[index]! + data[index]!
  }
  for (let index = 0; index < mono.length; index++) mono[index] = mono[index]! / channels
  return mono
}

export function readStereo(block: AudioBlock) {
  const left = readPlane(block, 0)
  const right = block.sample && block.sample.numberOfChannels > 1 ? readPlane(block, 1) : left
  return { left, right }
}

/**
 * A stateful, linear PCM resampler. It keeps interpolation state between decoded samples so
 * long media does not need to be materialized before feature extraction.
 */
export class StreamingLinearResampler {
  private readonly step: number
  private pending: Float32Array<ArrayBufferLike> = new Float32Array(0)
  private position = 0

  constructor(
    private readonly sourceSampleRate: number,
    private readonly targetSampleRate: number,
  ) {
    if (!Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
      throw new Error('音频采样率无效')
    }
    this.step = sourceSampleRate / targetSampleRate
  }

  push(samples: Float32Array, onSamples: (samples: Float32Array) => void): void {
    if (samples.length === 0) {
      return
    }
    if (this.sourceSampleRate === this.targetSampleRate) {
      onSamples(samples)
      return
    }

    const combined = new Float32Array(this.pending.length + samples.length)
    combined.set(this.pending)
    combined.set(samples, this.pending.length)
    this.pending = combined
    const output = new Float32Array(Math.ceil(this.pending.length / this.step))
    let outputLength = 0

    while (this.position + 1 < this.pending.length) {
      const index = Math.floor(this.position)
      const fraction = this.position - index
      const first = this.pending[index] ?? 0
      const second = this.pending[index + 1] ?? first
      output[outputLength++] = first + (second - first) * fraction
      this.position += this.step
    }

    const consumed = Math.min(this.pending.length, Math.floor(this.position))
    if (consumed > 0) {
      this.pending = this.pending.slice(consumed)
      this.position -= consumed
    }

    if (outputLength > 0) {
      onSamples(output.subarray(0, outputLength))
    }
  }

  finish(onSamples: (samples: Float32Array) => void): void {
    if (this.sourceSampleRate === this.targetSampleRate || this.pending.length === 0) {
      return
    }

    const lastSample = this.pending[this.pending.length - 1] ?? 0
    const output: number[] = []
    while (this.position < this.pending.length) {
      const index = Math.floor(this.position)
      const fraction = this.position - index
      const first = this.pending[index] ?? lastSample
      const second = this.pending[index + 1] ?? lastSample
      output.push(first + (second - first) * fraction)
      this.position += this.step
    }
    this.pending = new Float32Array(0)

    if (output.length > 0) {
      onSamples(Float32Array.from(output))
    }
  }
}

import { BEAT_THIS_HOP_LENGTH, BEAT_THIS_MEL_BINS, BEAT_THIS_SAMPLE_RATE } from './types'

const FFT_SIZE = 1024
const MEL_MIN_HZ = 30
const MEL_MAX_HZ = 11000
const REFLECT_PADDING = FFT_SIZE / 2
const FRAME_LENGTH_NORMALIZATION = Math.sqrt(FFT_SIZE)

function concatenateSamples(left: Float32Array, right: Float32Array): Float32Array {
  const merged = new Float32Array(left.length + right.length)
  merged.set(left)
  merged.set(right, left.length)
  return merged
}

function hertzToSlaneyMel(hertz: number): number {
  const frequencySpacing = 200 / 3
  const minLogHertz = 1000
  const minLogMel = minLogHertz / frequencySpacing
  const logStep = Math.log(6.4) / 27
  return hertz < minLogHertz
    ? hertz / frequencySpacing
    : minLogMel + Math.log(hertz / minLogHertz) / logStep
}

function slaneyMelToHertz(mel: number): number {
  const frequencySpacing = 200 / 3
  const minLogHertz = 1000
  const minLogMel = minLogHertz / frequencySpacing
  const logStep = Math.log(6.4) / 27
  return mel < minLogMel
    ? mel * frequencySpacing
    : minLogHertz * Math.exp(logStep * (mel - minLogMel))
}

function createSlaneyMelFilterBank() {
  const minMel = hertzToSlaneyMel(MEL_MIN_HZ)
  const maxMel = hertzToSlaneyMel(MEL_MAX_HZ)
  const melPoints = Array.from({ length: BEAT_THIS_MEL_BINS + 2 }, (_, index) =>
    slaneyMelToHertz(minMel + ((maxMel - minMel) * index) / (BEAT_THIS_MEL_BINS + 1)),
  )

  // 三角滤波器只在两个端点之间非零，保留原有的 Float32 权重和累加顺序。
  return Array.from({ length: BEAT_THIS_MEL_BINS }, (_, index) => {
    const lower = melPoints[index]!
    const center = melPoints[index + 1]!
    const upper = melPoints[index + 2]!
    const start = Math.floor((lower * FFT_SIZE) / BEAT_THIS_SAMPLE_RATE) + 1
    const stop = Math.ceil((upper * FFT_SIZE) / BEAT_THIS_SAMPLE_RATE)
    const weights = new Float32Array(stop - start)
    for (let bin = start; bin < stop; bin++) {
      const hertz = (bin * BEAT_THIS_SAMPLE_RATE) / FFT_SIZE
      weights[bin - start] = Math.min(
        (hertz - lower) / (center - lower),
        (upper - hertz) / (upper - center),
      )
    }
    return { start, weights }
  })
}

function fft(real: Float32Array, imaginary: Float32Array): void {
  const size = real.length
  for (let index = 1, reverse = 0; index < size; index++) {
    let bit = size >> 1
    while (reverse & bit) {
      reverse ^= bit
      bit >>= 1
    }
    reverse ^= bit
    if (index < reverse) {
      const realValue = real[index] ?? 0
      real[index] = real[reverse] ?? 0
      real[reverse] = realValue
      const imaginaryValue = imaginary[index] ?? 0
      imaginary[index] = imaginary[reverse] ?? 0
      imaginary[reverse] = imaginaryValue
    }
  }

  for (let width = 2; width <= size; width <<= 1) {
    const angle = (-2 * Math.PI) / width
    const cosine = Math.cos(angle)
    const sine = Math.sin(angle)
    const halfWidth = width >> 1

    for (let start = 0; start < size; start += width) {
      let currentCosine = 1
      let currentSine = 0
      for (let offset = 0; offset < halfWidth; offset++) {
        const evenIndex = start + offset
        const oddIndex = evenIndex + halfWidth
        const oddReal = real[oddIndex] ?? 0
        const oddImaginary = imaginary[oddIndex] ?? 0
        const transformedReal = oddReal * currentCosine - oddImaginary * currentSine
        const transformedImaginary = oddReal * currentSine + oddImaginary * currentCosine
        const evenReal = real[evenIndex] ?? 0
        const evenImaginary = imaginary[evenIndex] ?? 0

        real[oddIndex] = evenReal - transformedReal
        imaginary[oddIndex] = evenImaginary - transformedImaginary
        real[evenIndex] = evenReal + transformedReal
        imaginary[evenIndex] = evenImaginary + transformedImaginary

        const nextCosine = currentCosine * cosine - currentSine * sine
        currentSine = currentCosine * sine + currentSine * cosine
        currentCosine = nextCosine
      }
    }
  }
}

/** Streams Beat This-compatible log-Mel frames with bounded PCM memory. */
export class StreamingLogMel {
  private readonly window = new Float32Array(FFT_SIZE)
  private readonly melFilterBank = createSlaneyMelFilterBank()
  private readonly magnitudes = new Float32Array(FFT_SIZE / 2 + 1)
  private readonly real = new Float32Array(FFT_SIZE)
  private readonly imaginary = new Float32Array(FFT_SIZE)
  private initialSamples: Float32Array<ArrayBufferLike> = new Float32Array(0)
  private tailSamples: Float32Array<ArrayBufferLike> = new Float32Array(0)
  private pending: Float32Array<ArrayBufferLike> = new Float32Array(0)
  private pendingOffset = 0
  private started = false

  constructor(private readonly onFeature: (feature: Float32Array) => void) {
    for (let index = 0; index < FFT_SIZE; index++) {
      this.window[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / FFT_SIZE)
    }
  }

  push(samples: Float32Array): void {
    if (samples.length === 0) {
      return
    }

    this.tailSamples = concatenateSamples(this.tailSamples, samples)
    if (this.tailSamples.length > REFLECT_PADDING + 1) {
      this.tailSamples = this.tailSamples.slice(-(REFLECT_PADDING + 1))
    }

    if (!this.started) {
      this.initialSamples = concatenateSamples(this.initialSamples, samples)
      if (this.initialSamples.length <= REFLECT_PADDING) {
        return
      }

      const leftPadding = new Float32Array(REFLECT_PADDING)
      for (let index = 0; index < REFLECT_PADDING; index++) {
        leftPadding[index] = this.initialSamples[REFLECT_PADDING - index] ?? 0
      }
      this.started = true
      this.appendToPending(leftPadding)
      this.appendToPending(this.initialSamples)
      this.initialSamples = new Float32Array(0)
      return
    }

    this.appendToPending(samples)
  }

  finish(): void {
    if (!this.started) return

    const rightPadding = new Float32Array(REFLECT_PADDING)
    const tailEnd = this.tailSamples.length - 1
    for (let index = 0; index < REFLECT_PADDING; index++) {
      rightPadding[index] = this.tailSamples[tailEnd - 1 - index] ?? 0
    }
    this.appendToPending(rightPadding)
  }

  private appendToPending(samples: Float32Array): void {
    const remaining = this.pending.subarray(this.pendingOffset)
    this.pending = concatenateSamples(remaining, samples)
    this.pendingOffset = 0

    while (this.pending.length - this.pendingOffset >= FFT_SIZE) {
      this.onFeature(this.createFeature(this.pendingOffset))
      this.pendingOffset += BEAT_THIS_HOP_LENGTH
    }

    if (this.pendingOffset > FFT_SIZE * 2) {
      this.pending = this.pending.slice(this.pendingOffset)
      this.pendingOffset = 0
    }
  }

  private createFeature(start: number): Float32Array {
    for (let index = 0; index < FFT_SIZE; index++) {
      this.real[index] = (this.pending[start + index] ?? 0) * (this.window[index] ?? 0)
      this.imaginary[index] = 0
    }
    fft(this.real, this.imaginary)

    const { magnitudes } = this
    for (let bin = 0; bin < magnitudes.length; bin++) {
      const real = this.real[bin] ?? 0
      const imaginary = this.imaginary[bin] ?? 0
      magnitudes[bin] = Math.hypot(real, imaginary) / FRAME_LENGTH_NORMALIZATION
    }

    const feature = new Float32Array(BEAT_THIS_MEL_BINS)
    for (let melIndex = 0; melIndex < BEAT_THIS_MEL_BINS; melIndex++) {
      let energy = 0
      const { start: first, weights } = this.melFilterBank[melIndex]!
      for (let offset = 0; offset < weights.length; offset++) {
        energy += magnitudes[first + offset]! * weights[offset]!
      }
      feature[melIndex] = Math.log1p(1000 * energy)
    }
    return feature
  }
}

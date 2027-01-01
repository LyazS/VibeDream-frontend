import { RENDERER_FPS } from '@/core/mediabunny/constant'
import { BEAT_THIS_FEATURE_FPS, type BeatDetectionMessage, type SourceBeat } from './types'

const PEAK_RADIUS = 3

function deduplicatePeaks(peaks: readonly number[]): number[] {
  if (peaks.length === 0) {
    return []
  }

  const sorted = [...peaks].sort((left, right) => left - right)
  const result: number[] = []
  let current = sorted[0] ?? 0
  let count = 1

  for (let i = 1; i < sorted.length; i++) {
    const candidate = sorted[i]!
    if (candidate - current <= 1) {
      count += 1
      current += (candidate - current) / count
      continue
    }
    result.push(current)
    current = candidate
    count = 1
  }
  result.push(current)
  return result
}

export function collectChunkPeaks(
  logits: Float32Array,
  chunkStartFrame: number,
  firstFrameToKeep: number,
  totalFrameCount: number,
): number[] {
  const peaks: number[] = []
  const firstIndex = Math.max(6, firstFrameToKeep - chunkStartFrame)
  const lastIndex = Math.min(logits.length - 6, totalFrameCount - chunkStartFrame)

  for (let index = firstIndex; index < lastIndex; index++) {
    const logit = logits[index] ?? Number.NEGATIVE_INFINITY
    if (logit <= 0) {
      continue
    }

    let maximum = Number.NEGATIVE_INFINITY
    for (let neighbor = index - PEAK_RADIUS; neighbor <= index + PEAK_RADIUS; neighbor++) {
      maximum = Math.max(maximum, logits[neighbor] ?? Number.NEGATIVE_INFINITY)
    }
    if (logit === maximum) {
      peaks.push(chunkStartFrame + index)
    }
  }

  return peaks
}

function normalizeBeatNumber(counter: number): SourceBeat['beat'] {
  return (((counter - 1) % 4) + 1) as SourceBeat['beat']
}

/** Align downbeats to the sorted beat peaks, then apply Beat This infer_beat_numbers. */
export function postprocessBeatFrames(
  beatPeakFrames: readonly number[],
  downbeatPeakFrames: readonly number[],
): Array<{ frame: number; beat: SourceBeat['beat'] }> {
  const beatFrames = deduplicatePeaks(beatPeakFrames)
  if (!beatFrames.length) return []

  const downbeatIndices: number[] = []
  let nearest = 0
  for (const downbeat of deduplicatePeaks(downbeatPeakFrames)) {
    // 两组峰值均已排序，等距时保留前一个节拍。
    while (
      nearest + 1 < beatFrames.length &&
      Math.abs(beatFrames[nearest + 1]! - downbeat) < Math.abs(beatFrames[nearest]! - downbeat)
    )
      nearest++
    if (downbeatIndices.at(-1) !== nearest) downbeatIndices.push(nearest)
  }

  const firstDownbeatIndex = downbeatIndices[0]
  const secondDownbeatIndex = downbeatIndices[1]
  const beatsInFirstMeasure =
    firstDownbeatIndex !== undefined && secondDownbeatIndex !== undefined
      ? secondDownbeatIndex - firstDownbeatIndex
      : 1
  let counter =
    firstDownbeatIndex !== undefined && firstDownbeatIndex < beatsInFirstMeasure
      ? beatsInFirstMeasure - firstDownbeatIndex
      : 1
  let nextDownbeatIndex = 0

  return beatFrames.map((frame, index) => {
    if (index === downbeatIndices[nextDownbeatIndex]) {
      counter = 1
      nextDownbeatIndex += 1
    } else {
      counter += 1
    }
    return { frame, beat: normalizeBeatNumber(counter) }
  })
}

// 模型可能把后面的节奏外推到补零区。只记录缺少 PCM 的帧区间，真实静音仍交给模型。
export class BeatAudioGaps {
  private samples = 0
  private readonly gaps: { start: number; stop: number }[] = []

  constructor(private readonly rate: number) {}

  append(frameCount: number, hasAudio: boolean) {
    const before = this.samples
    this.samples += frameCount
    if (hasAudio) return
    const start = Math.ceil((before * RENDERER_FPS) / this.rate)
    const stop = Math.ceil((this.samples * RENDERER_FPS) / this.rate)
    if (start >= stop) return
    const last = this.gaps.at(-1)
    if (last && last.stop === start) last.stop = stop
    else this.gaps.push({ start, stop })
  }

  filter(sorted: SourceBeat[], sourceStart: number) {
    if (!this.gaps.length) return sorted
    let i = 0
    return sorted.filter(({ sourceFrame }) => {
      const frame = sourceFrame - sourceStart
      while (i < this.gaps.length && this.gaps[i]!.stop <= frame) i++
      return i === this.gaps.length || frame < this.gaps[i]!.start
    })
  }
}

export function mapMarksToSource(
  beatMarks: Array<{ frame: number; beat: SourceBeat['beat'] }>,
  sourceRange: BeatDetectionMessage['sourceRange'],
): SourceBeat[] {
  if (sourceRange.stop <= sourceRange.start) {
    return []
  }

  const marksBySourceFrame = new Map<number, SourceBeat>()
  for (const mark of beatMarks) {
    const sourceFrame =
      sourceRange.start + Math.round((mark.frame / BEAT_THIS_FEATURE_FPS) * RENDERER_FPS)
    if (sourceFrame < sourceRange.start || sourceFrame >= sourceRange.stop) {
      continue
    }

    const existing = marksBySourceFrame.get(sourceFrame)
    if (!existing || mark.beat === 1) {
      marksBySourceFrame.set(sourceFrame, { sourceFrame, beat: mark.beat })
    }
  }

  return Array.from(marksBySourceFrame.values()).sort(
    (left, right) => left.sourceFrame - right.sourceFrame,
  )
}

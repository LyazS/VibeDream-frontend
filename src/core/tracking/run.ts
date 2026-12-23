import type { Box, Span, SubjectSample, TrackFrame } from './track'

export interface Tracker<T> {
  initialize(image: T, box: Box): void
  track(image: T): Promise<TrackFrame>
}

export interface RunOptions<T = ImageData> {
  pivot: number
  seed: TrackFrame
  span: Span
  stopBelow?: number
  signal: AbortSignal
  read: (start: number, last: number) => AsyncIterable<{ index: number; image: T }>
  createTracker: () => Promise<Tracker<T>>
  progress: (index: number) => void
}

/** Sweep forward first, then initialize a fresh tracker at the same pivot for reverse. */
export async function runTracking<T>(options: RunOptions<T>) {
  const { pivot, span, seed, signal, stopBelow = 0.35 } = options
  if (pivot < span.start || pivot >= span.end) throw new RangeError('Invalid tracking range')
  // Neither sweep is guaranteed to reach its requested boundary.
  const backward: SubjectSample[] = []
  const forward: SubjectSample[] = []
  async function sweep(last: number) {
    const step = last < pivot ? -1 : 1
    const samples = step < 0 ? backward : forward
    let lowScores = 0
    let tracker: Tracker<T> | undefined
    let expected = pivot
    for await (const { index, image } of options.read(pivot, last)) {
      signal.throwIfAborted()
      if (index !== expected) throw new Error('Missing video sample')
      if (index === pivot) {
        if (index !== last) {
          tracker = await options.createTracker()
          signal.throwIfAborted()
          tracker.initialize(image, seed.box)
        }
        if (!forward.length) {
          forward.push({ frame: pivot, ...seed })
          options.progress(pivot)
        }
      } else {
        if (!tracker) throw new Error('Missing tracking seed')
        const result = await tracker.track(image)
        signal.throwIfAborted()
        samples.push({ frame: index, ...result })
        options.progress(index)
        lowScores = stopBelow > 0 && result.score < stopBelow ? lowScores + 1 : 0
        if (lowScores === 3) return
      }
      expected += step
    }
    signal.throwIfAborted()
    if (expected !== last + step) throw new Error('Incomplete video samples')
  }
  if (pivot + 1 < span.end || span.start === pivot) await sweep(span.end - 1)
  if (pivot > span.start) await sweep(span.start)
  signal.throwIfAborted()
  return backward.length ? backward.reverse().concat(forward) : forward
}

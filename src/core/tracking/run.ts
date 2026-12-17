import type { Box, Span, TrackFrame } from './track'

export interface Tracker<T> {
  initialize(image: T, box: Box): void
  track(image: T): Promise<TrackFrame>
}

export interface RunOptions<T = ImageData> {
  pivot: number
  seed: TrackFrame
  span: Span
  signal: AbortSignal
  read: (start: number, last: number) => AsyncIterable<{ index: number; image: T }>
  createTracker: () => Promise<Tracker<T>>
  progress: (index: number, image: T, frame: TrackFrame) => void | Promise<void>
  onFrame: (index: number) => void
}

/** Sweep forward first, then initialize a fresh tracker at the same pivot for reverse. */
export async function runTracking<T>(options: RunOptions<T>) {
  const { pivot, span, seed, signal } = options
  if (pivot < span.start || pivot >= span.end) throw new RangeError('Invalid tracking range')
  let seeded = false
  async function sweep(last: number) {
    const step = last < pivot ? -1 : 1
    let tracker: Tracker<T> | undefined
    let expected = pivot
    options.onFrame(expected)
    for await (const { index, image } of options.read(pivot, last)) {
      signal.throwIfAborted()
      if (index !== expected) throw new Error('Missing video sample')
      let result: TrackFrame
      if (index === pivot) {
        result = seed
        if (index !== last) {
          tracker = await options.createTracker()
          signal.throwIfAborted()
          tracker.initialize(image, seed.box)
        }
      } else {
        if (!tracker) throw new Error('Missing tracking seed')
        result = await tracker.track(image)
        signal.throwIfAborted()
      }
      if (index !== pivot || !seeded) {
        seeded = true
        await options.progress(index, image, result)
        signal.throwIfAborted()
      }
      expected += step
      if (index !== last) options.onFrame(expected)
    }
    signal.throwIfAborted()
    if (expected !== last + step) throw new Error('Incomplete video samples')
  }
  if (pivot + 1 < span.end || span.start === pivot) await sweep(span.end - 1)
  if (pivot > span.start) await sweep(span.start)
}

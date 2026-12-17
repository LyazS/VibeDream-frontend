import { RENDERER_FPS } from '@/core/mediabunny/constant'
import { REVIEW_THRESHOLD, type Box, type Frames, type Span, type SubjectTrack } from './track'

// LCTR v1, little-endian. The separate flag plane keeps every Float32 aligned.
const MAGIC = 0x5254434c
const VERSION = 1
const HEADER = 16
const RUN = 8
const SAMPLE = 20
const MAX_FRAME = 0xffffffff

export type TrackStats = Pick<SubjectTrack, 'start' | 'end' | 'count' | 'reviewCount'>

function check(valid: boolean): asserts valid {
  if (!valid) throw new Error('Invalid subject tracking data')
}

// Reject impossible sizes before loading an entire file into memory.
export function checkTrackSize(size: number, count: number) {
  const runBytes = size - HEADER - count * (SAMPLE + 1)
  check(runBytes >= RUN && runBytes <= RUN * count && runBytes % RUN === 0)
}

function validSample(x: number, y: number, w: number, h: number, score: number) {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    w > 0 &&
    Number.isFinite(w) &&
    h > 0 &&
    Number.isFinite(h) &&
    Number.isFinite(score)
  )
}

export function encodeTrack(frames: Frames) {
  const keys = Object.keys(frames)
  check(keys.length > 0 && keys.length <= MAX_FRAME)
  const runs: Span[] = []
  // JS enumerates nonnegative integer property keys in ascending order.
  for (const key of keys) {
    const i = Number(key)
    check(Number.isInteger(i) && i >= 0 && i < MAX_FRAME && String(i) === key)
    const prev = runs.at(-1)
    if (prev?.end === i) prev.end++
    else runs.push({ start: i, end: i + 1 })
  }

  const count = keys.length
  const base = HEADER + runs.length * RUN
  const flags = base + count * SAMPLE
  const buffer = new ArrayBuffer(flags + count)
  const view = new DataView(buffer)
  view.setUint32(0, MAGIC, true)
  view.setUint16(4, VERSION, true)
  view.setUint16(6, RENDERER_FPS, true)
  view.setUint32(8, runs.length, true)
  view.setUint32(12, count, true)
  runs.forEach(({ start, end }, i) => {
    view.setUint32(HEADER + RUN * i, start, true)
    view.setUint32(HEADER + RUN * i + 4, end - start, true)
  })
  let reviewCount = 0
  keys.forEach((key, i) => {
    const { box, score, confirmed } = frames[Number(key)]
    const offset = base + i * SAMPLE
    check(confirmed === undefined || typeof confirmed === 'boolean')
    const confidence = Math.fround(score)
    check(
      validSample(
        Math.fround(box[0]),
        Math.fround(box[1]),
        Math.fround(box[2]),
        Math.fround(box[3]),
        confidence,
      ),
    )
    for (let k = 0; k < 4; k++) view.setFloat32(offset + k * 4, box[k], true)
    view.setFloat32(offset + 16, confidence, true)
    view.setUint8(flags + i, confirmed ? 1 : 0)
    if (!confirmed && confidence < REVIEW_THRESHOLD) reviewCount++
  })
  const stats: TrackStats = { start: runs[0].start, end: runs.at(-1)!.end, count, reviewCount }
  return { blob: new Blob([buffer], { type: 'application/octet-stream' }), stats }
}

/** Only allocate frame objects when opening a draft.
 * For a trimmed list row compute the visible summary directly from the binary. */
export function readTrackData(buffer: ArrayBuffer, expected: TrackStats, visible?: Span) {
  const { stats, frames, intervals } = indexTrackData(buffer, expected, visible)
  return { stats, frames, intervals }
}

export function indexTrackData(buffer: ArrayBuffer, expected: TrackStats, visible?: Span) {
  const view = new DataView(buffer)
  check(buffer.byteLength >= HEADER && view.getUint32(0, true) === MAGIC)
  check(view.getUint16(4, true) === VERSION && view.getUint16(6, true) === RENDERER_FPS)
  const runs = view.getUint32(8, true)
  const count = view.getUint32(12, true)
  const base = HEADER + runs * RUN
  const flags = base + count * SAMPLE
  check(
    runs > 0 && runs <= count && count === expected.count && flags + count === buffer.byteLength,
  )
  const frames: Frames = {}
  const first = visible?.start ?? expected.start
  const stats: TrackStats = { start: first, end: first, count: 0, reviewCount: 0 }
  let n = 0
  let end = 0
  const offsets: number[] = []
  const intervals: Span[] = []
  let reviews = 0
  for (let r = 0; r < runs; r++) {
    const start = view.getUint32(HEADER + r * RUN, true)
    const length = view.getUint32(HEADER + r * RUN + 4, true)
    check(r === 0 ? start === expected.start : start > end)
    end = start + length
    check(length > 0 && end <= MAX_FRAME && n + length <= count)
    offsets.push(n)
    intervals.push({ start, end })
    for (let i = start; i < end; i++, n++) {
      const offset = base + n * SAMPLE
      const x = view.getFloat32(offset, true)
      const y = view.getFloat32(offset + 4, true)
      const w = view.getFloat32(offset + 8, true)
      const h = view.getFloat32(offset + 12, true)
      const score = view.getFloat32(offset + 16, true)
      const flag = view.getUint8(flags + n)
      check(flag <= 1 && validSample(x, y, w, h, score))
      const review = flag === 0 && score < REVIEW_THRESHOLD
      if (review) reviews++
      if (visible && (i < visible.start || i >= visible.end)) continue
      if (!stats.count) stats.start = i
      stats.end = i + 1
      stats.count++
      if (review) stats.reviewCount++
      if (!visible) frames[i] = { box: [x, y, w, h], score, confirmed: flag === 1 }
    }
  }
  check(n === count && end === expected.end && reviews === expected.reviewCount)
  // Seek directly into a verified run. Missing samples never borrow a neighbouring box.
  function sampleIndex(frame: number): number | undefined {
    let lo = 0
    let hi = intervals.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const { start, end } = intervals[mid]
      if (frame < start) hi = mid
      else if (frame >= end) lo = mid + 1
      else {
        return offsets[mid] + frame - start
      }
    }
  }
  function boxAt(frame: number): Box | undefined {
    const index = sampleIndex(frame)
    if (index === undefined) return
    const at = base + index * SAMPLE
    return [
      view.getFloat32(at, true),
      view.getFloat32(at + 4, true),
      view.getFloat32(at + 8, true),
      view.getFloat32(at + 12, true),
    ]
  }
  function needsReview(frame: number) {
    const index = sampleIndex(frame)
    return (
      index !== undefined &&
      view.getUint8(flags + index) === 0 &&
      view.getFloat32(base + index * SAMPLE + 16, true) < REVIEW_THRESHOLD
    )
  }
  // Transfer only copies. The verified DataView remains usable for editing and raw preview.
  function copySamples() {
    return {
      samples: buffer.slice(base, flags),
      confirmed: new Uint8Array(buffer.slice(flags)),
      ends: Uint32Array.from(offsets, (_, i) => offsets[i + 1] ?? count),
    }
  }
  return { stats, frames, intervals, boxAt, needsReview, sampleIndex, copySamples }
}

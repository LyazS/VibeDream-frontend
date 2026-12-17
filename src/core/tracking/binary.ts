import { frameAt, intersects, type TimeSpan } from './time'
import { REVIEW_THRESHOLD, type Box, type Frames, type Span, type SubjectTrack } from './track'

// LCTR v2, little-endian. Runs (count, exclusive endUs), then separate
// planes for exact integer Float64 PTS, Float32 boxes/scores and Uint8 flags.
const MAGIC = 0x5254434c
const VERSION = 2
const HEADER = 16
const RUN = 12
const SAMPLE = 20
const MAX_FRAME = 0xffffffff

export type TrackStats = Pick<SubjectTrack, 'startUs' | 'endUs' | 'count' | 'reviewCount'>

function check(valid: boolean): asserts valid {
  if (!valid) throw new Error('Invalid subject tracking data')
}

// Project cleanup must leave unsupported LCTR files alone, including
// older revisions which no longer have a descriptor in the media metadata.
export async function hasUnsupportedTrackVersion(blob: Blob) {
  if (blob.size < 6) return false
  const header = new DataView(await blob.slice(0, 6).arrayBuffer())
  return header.getUint32(0, true) === MAGIC && header.getUint16(4, true) !== VERSION
}

// Reject impossible sizes before loading an entire file into memory.
export function checkTrackSize(size: number, count: number) {
  const runBytes = size - HEADER - count * (SAMPLE + 9)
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

export function encodeTrack(frames: Frames, times: Float64Array) {
  const keys = Object.keys(frames)
  check(keys.length > 0 && keys.length <= MAX_FRAME)
  const runs: Span[] = []
  // JS enumerates nonnegative integer property keys in ascending order.
  for (const key of keys) {
    const i = Number(key)
    check(Number.isInteger(i) && i >= 0 && i < times.length - 1 && String(i) === key)
    const prev = runs.at(-1)
    if (prev?.end === i) prev.end++
    else runs.push({ start: i, end: i + 1 })
  }

  const count = keys.length
  const pts = HEADER + runs.length * RUN
  const base = pts + 8 * count
  const flags = base + count * SAMPLE
  const buffer = new ArrayBuffer(flags + count)
  const view = new DataView(buffer)
  view.setUint32(0, MAGIC, true)
  view.setUint16(4, VERSION, true)
  view.setUint32(8, runs.length, true)
  view.setUint32(12, count, true)
  runs.forEach(({ start, end }, i) => {
    check(!i || times[start] > times[runs[i - 1].end])
    view.setUint32(HEADER + RUN * i, end - start, true)
    view.setFloat64(HEADER + RUN * i + 4, times[end], true)
  })
  let reviewCount = 0
  keys.forEach((key, i) => {
    const index = Number(key)
    check(
      Number.isSafeInteger(times[index]) &&
        Number.isSafeInteger(times[index + 1]) &&
        times[index] < times[index + 1],
    )
    view.setFloat64(pts + i * 8, times[index], true)
    const { box, score, confirmed } = frames[index]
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
  const stats: TrackStats = {
    startUs: times[runs[0].start],
    endUs: times[runs.at(-1)!.end],
    count,
    reviewCount,
  }
  return { blob: new Blob([buffer], { type: 'application/octet-stream' }), stats }
}

export function indexTrackData(buffer: ArrayBuffer, expected: TrackStats) {
  const view = new DataView(buffer)
  check(buffer.byteLength >= HEADER && view.getUint32(0, true) === MAGIC)
  check(view.getUint16(4, true) === VERSION && view.getUint16(6, true) === 0)
  const runs = view.getUint32(8, true)
  const count = view.getUint32(12, true)
  const pts = HEADER + runs * RUN
  const base = pts + 8 * count
  const flags = base + count * SAMPLE
  check(
    runs > 0 && runs <= count && count === expected.count && flags + count === buffer.byteLength,
  )
  const times = new Float64Array(count)
  const intervals: TimeSpan[] = []
  const ends = new Uint32Array(runs)
  let reviews = 0
  let n = 0
  let hasLongRun = false

  function box(i: number): Box {
    const at = base + i * SAMPLE
    return [
      view.getFloat32(at, true),
      view.getFloat32(at + 4, true),
      view.getFloat32(at + 8, true),
      view.getFloat32(at + 12, true),
    ]
  }
  const score = (i: number) => view.getFloat32(base + i * SAMPLE + 16, true)
  const confirmed = (i: number) => view.getUint8(flags + i) === 1
  const review = (i: number) => !confirmed(i) && score(i) < REVIEW_THRESHOLD
  for (let r = 0; r < runs; r++) {
    const length = view.getUint32(HEADER + r * RUN, true)
    const endUs = view.getFloat64(HEADER + r * RUN + 4, true)
    check(length > 0 && n + length <= count && Number.isSafeInteger(endUs))
    hasLongRun ||= length >= 3
    const startUs = view.getFloat64(pts + n * 8, true)
    check(r === 0 ? startUs === expected.startUs : startUs > intervals[r - 1].endUs)
    intervals.push({ startUs, endUs })
    ends[r] = n + length
    for (; n < ends[r]; n++) {
      const t = view.getFloat64(pts + n * 8, true)
      times[n] = t
      check(Number.isSafeInteger(t) && (!n || t > times[n - 1]) && t < endUs)
      check(view.getUint8(flags + n) <= 1 && validSample(...box(n), score(n)))
      if (review(n)) reviews++
    }
  }
  check(
    n === count && intervals[runs - 1].endUs === expected.endUs && reviews === expected.reviewCount,
  )

  function sampleIndex(us: number) {
    if (!Number.isSafeInteger(us)) return
    let lo = 0,
      hi = runs
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      const { startUs, endUs } = intervals[mid]
      if (us < startUs) hi = mid
      else if (us >= endUs) lo = mid + 1
      else return { i: frameAt(times, us, mid ? ends[mid - 1] : 0, ends[mid]), end: ends[mid] }
    }
  }

  function sampleAt(us: number, adjust?: (raw: Box, i: number) => Box): Box | undefined {
    const match = sampleIndex(us)
    if (!match) return
    const { i, end } = match
    const a = adjust ? adjust(box(i), i) : box(i)
    if (us === times[i] || i + 1 === end) return a
    const b = adjust ? adjust(box(i + 1), i + 1) : box(i + 1)
    const t = (us - times[i]) / (times[i + 1] - times[i])
    return a.map((v, k) => v + (b[k] - v) * t) as Box
  }

  function needsReview(us: number) {
    const match = sampleIndex(us)
    return !!match && review(match.i)
  }

  function copySamples() {
    return {
      times: times.slice(),
      samples: buffer.slice(base, flags),
      confirmed: new Uint8Array(buffer.slice(flags)),
      ends: ends.slice(),
    }
  }

  function read(target: TimeSpan | Float64Array) {
    const frames: Frames = {}
    const edit = target instanceof Float64Array
    const first = edit ? expected.startUs : target.startUs
    const stats: TrackStats = { startUs: first, endUs: first, count: 0, reviewCount: 0 }
    let i = 0
    for (let r = 0; r < runs; r++) {
      const run = intervals[r]
      if (!edit && !intersects(target, run)) {
        i = ends[r]
        continue
      }
      let index = edit ? frameAt(target, run.startUs) : 0
      if (!edit && target.startUs > run.startUs) i = frameAt(times, target.startUs, i, ends[r])
      for (; i < ends[r]; i++, index++) {
        const startUs = times[i]
        const endUs = i + 1 === ends[r] ? run.endUs : times[i + 1]
        if (edit) {
          check(target[index] === startUs && target[index + 1] === endUs)
          frames[index] = { box: box(i), score: score(i), confirmed: confirmed(i) }
        } else if (startUs >= target.endUs) break
        if (!stats.count) stats.startUs = edit ? startUs : Math.max(target.startUs, startUs)
        stats.endUs = edit ? endUs : Math.min(target.endUs, endUs)
        stats.count++
        if (review(i)) stats.reviewCount++
      }
      i = ends[r]
    }
    return { stats, frames, intervals }
  }

  return { intervals, hasLongRun, sampleAt, needsReview, sampleIndex, copySamples, read }
}

export function readTrackData(
  buffer: ArrayBuffer,
  expected: TrackStats,
  target: TimeSpan | Float64Array,
) {
  return indexTrackData(buffer, expected).read(target)
}

import type { indexTrackData } from './binary'
import type { Box } from './track'
import { tuning as cfg, type SmoothingSettings } from './smoothingConfig'

export type Samples = ReturnType<ReturnType<typeof indexTrackData>['copySamples']>
type Channels = [Float64Array, Float64Array, Float64Array, Float64Array]

const clip01 = (x: number) => Math.max(0, Math.min(1, x))
const square = (x: number) => x * x

function scaleAt(scales: Float64Array, i: number, start: number, end: number) {
  const window = scales.slice(Math.max(start, i - 2), Math.min(end, i + 3)).sort()
  return (window[window.length >> 1] + window[(window.length - 1) >> 1]) / 2
}

// Keep the original tuning units (one 30 fps interval) while integrating
// over the actual elapsed time, including unequal gaps around a sample.
function dt(times: Float64Array, i: number) {
  return ((times[i] - times[i - 1]) * 30) / 1e6
}

function between(times: Float64Array, i: number, step: number, a: number, b: number) {
  return a + ((b - a) * (times[i] - times[i - step])) / (times[i + step] - times[i - step])
}

function isolated(times: Float64Array, x: Float64Array, y: Float64Array, i: number, sigma: number) {
  const speed = (v: Float64Array, k: number) => (v[k] - v[k - 1]) / dt(times, k)
  function velocityDiff(v: Float64Array) {
    return speed(v, i - 1) - speed(v, i + 2)
  }
  function predictionDiff(v: Float64Array) {
    return (
      v[i - 1] + speed(v, i - 1) * dt(times, i) - (v[i + 1] - speed(v, i + 2) * dt(times, i + 1))
    )
  }
  const deviation = (v: Float64Array) => v[i] - between(times, i, 1, v[i - 1], v[i + 1])
  const limit = cfg.agreement * sigma
  return (
    Math.hypot(velocityDiff(x), velocityDiff(y)) <= limit &&
    Math.hypot(predictionDiff(x), predictionDiff(y)) <= limit &&
    Math.hypot(deviation(x), deviation(y)) > cfg.outlier * sigma
  )
}

// One channel at a time. Each row holds [value, velocity, P00, P01, P11] twice,
// first the prediction, then the Joseph update. The next prediction is reused verbatim by RTS.
function solve(
  times: Float64Array,
  z: Float64Array,
  start: number,
  end: number,
  q: Float64Array,
  r: Float64Array,
  initialVariance: number,
  work: Float64Array,
  output: Float32Array,
  channel: number,
) {
  let x = z[start],
    v = 0,
    a = r[start],
    b = 0,
    c = initialVariance
  for (let i = start; i < end; i++) {
    const k = (i - start) * 10
    if (i !== start) {
      const t = dt(times, i)
      x += v * t
      a += 2 * t * b + t * t * c + (q[i] * t * t * t) / 3
      b += t * c + (q[i] * t * t) / 2
      c += q[i] * t
      work[k] = x
      work[k + 1] = v
      work[k + 2] = a
      work[k + 3] = b
      work[k + 4] = c
      // Negative R marks a skipped observation.
      if (r[i] >= 0) {
        const s = a + r[i]
        if (!(s > 0 && Number.isFinite(s))) return false
        const kx = a / s,
          kv = b / s,
          residual = z[i] - x
        x += kx * residual
        v += kv * residual
        c = c - 2 * kv * b + kv * kv * a + kv * kv * r[i]
        b = (1 - kx) * (b - kv * a) + kx * kv * r[i]
        a = square(1 - kx) * a + square(kx) * r[i]
      }
    }
    work[k + 5] = x
    work[k + 6] = v
    work[k + 7] = a
    work[k + 8] = b
    work[k + 9] = c
  }
  for (let i = end - 1; i >= start; i--) {
    if (i < end - 1) {
      const k = (i + 1 - start) * 10
      // Solve L Lᵀ d = (Xˢ - X⁻) before multiplying by Pᶠ Fᵀ.
      const l00 = Math.sqrt(work[k + 2])
      const l10 = work[k + 3] / l00
      const l11 = Math.sqrt(work[k + 4] - l10 * l10)
      if (!(l00 > 0 && l11 > 0)) return false
      const y0 = (x - work[k]) / l00
      const d1 = (v - work[k + 1] - l10 * y0) / l11 / l11
      const d0 = (y0 - l10 * d1) / l00
      a = work[k - 3]
      b = work[k - 2]
      c = work[k - 1]
      const t = dt(times, i + 1)
      x = work[k - 5] + (a + t * b) * d0 + b * d1
      v = work[k - 4] + (b + t * c) * d0 + c * d1
    }
    const at = 4 * i + channel
    output[at] = x
    if (!Number.isFinite(output[at]) || !Number.isFinite(v)) return false
  }
  return true
}

/** Dense offsets only. A NaN first channel means to use all four original components exactly. */
export function smoothTrack({ times, samples, confirmed, ends }: Samples) {
  const n = confirmed.length
  const view = new DataView(samples)
  const array = () => new Float64Array(n)
  const z: Channels = [array(), array(), array(), array()]
  const score = array(),
    scale = array(),
    d = array()
  const output = new Float32Array(4 * n).fill(NaN)
  for (let i = 0; i < n; i++) {
    const k = 20 * i
    const w = view.getFloat32(k + 8, true),
      h = view.getFloat32(k + 12, true)
    z[0][i] = view.getFloat32(k, true) + w / 2
    z[1][i] = view.getFloat32(k + 4, true) + h / 2
    z[2][i] = Math.log(w)
    z[3][i] = Math.log(h)
    scale[i] = Math.sqrt(w * h)
    score[i] = view.getFloat32(k + 16, true)
  }
  const skip = new Uint8Array(n),
    cut = new Uint8Array(n)
  const q = array(),
    r = array()
  let work = new Float64Array(0)
  const sigma = (i: number, group: number) =>
    group ? cfg.logSize : Math.max(cfg.minPixels, cfg.relativePosition * d[i])
  const trusted = (i: number) => confirmed[i] || score[i] >= cfg.confidence
  function adjusted(channel: number, i: number) {
    const v = z[channel]
    return skip[i] & (channel < 2 ? 1 : 2) ? between(times, i, 1, v[i - 1], v[i + 1]) : v[i]
  }

  function filter(start: number, end: number, group: number) {
    const channel = group * 2
    let previousTurn = 0
    for (let i = start; i < end; i++) {
      const noise = sigma(i, group)
      const deviation = (axis: number, step: number) =>
        adjusted(axis, i) -
        between(times, i, step, adjusted(axis, i - step), adjusted(axis, i + step))
      const residual = (step: number) =>
        Math.hypot(deviation(channel, step), deviation(channel + 1, step)) / noise
      const turn =
        i >= start + 2 && i + 2 < end ? clip01((residual(2) - cfg.turnStart) / cfg.turnRange) : 0
      const bias =
        i > start && i + 1 < end ? clip01((residual(1) - cfg.residualStart) / cfg.residualRange) : 0
      const low = clip01((cfg.confidence - score[i]) / cfg.confidence)
      q[i] = square(noise * (cfg.processBase + cfg.processBoost * Math.max(turn, previousTurn)))
      r[i] = confirmed[i]
        ? 0
        : skip[i] & (1 << group)
          ? -1
          : square(noise) * (1 + cfg.penalty * low * bias * (1 - turn))
      previousTurn = turn
    }
    for (const axis of [channel, channel + 1]) {
      if (
        !solve(
          times,
          z[axis],
          start,
          end,
          q,
          r,
          cfg.initialVelocityVariance * square(sigma(start, group)),
          work,
          output,
          axis,
        )
      )
        return false
    }
    return true
  }

  function segment(start: number, end: number) {
    if (end - start < 3) return
    for (let i = start; i < end; i++) d[i] = scaleAt(scale, i, start, end)
    if (work.length < (end - start) * 10) work = new Float64Array((end - start) * 10)
    if (!filter(start, end, 0) || !filter(start, end, 1)) {
      output.fill(NaN, 4 * start, 4 * end)
      console.warn('轨迹平滑数值异常，保留原始框', start, end)
    }
    for (const i of [start, end - 1]) if (confirmed[i]) output.fill(NaN, 4 * i, 4 * i + 4)
  }

  function interval(start: number, end: number) {
    if (end - start < 3) return
    for (let i = start; i < end; i++) {
      d[i] = scaleAt(scale, i, start, end)
      if (
        i < start + 2 ||
        i + 2 >= end ||
        trusted(i) ||
        !trusted(i - 2) ||
        !trusted(i - 1) ||
        !trusted(i + 1) ||
        !trusted(i + 2)
      )
        continue
      if (isolated(times, z[0], z[1], i, sigma(i, 0))) skip[i] |= 1
      if (isolated(times, z[2], z[3], i, sigma(i, 1))) skip[i] |= 2
    }
    // First mark all cuts without changing any outlier decision. Each cancellation
    // affects just two edges, so even a cascade of new cuts remains linear.
    const queue: number[] = []
    function checkEdge(i: number) {
      if (cut[i]) return
      const delta = (axis: number) => (adjusted(axis, i) - adjusted(axis, i - 1)) / dt(times, i)
      if (
        Math.hypot(delta(0), delta(1)) > cfg.jump * Math.min(d[i - 1], d[i]) ||
        Math.max(Math.abs(delta(2)), Math.abs(delta(3))) > cfg.logJump
      ) {
        cut[i] = 1
        queue.push(i)
      }
    }
    for (let i = start + 1; i < end; i++) checkEdge(i)
    for (const edge of queue) {
      for (let i = Math.max(start, edge - 2); i < Math.min(end, edge + 2); i++) {
        if (!skip[i]) continue
        skip[i] = 0
        checkEdge(i)
        checkEdge(i + 1)
      }
    }
    let from = start
    for (let i = start + 1; i < end; i++) {
      if (!cut[i]) continue
      segment(from, i)
      from = i
    }
    segment(from, end)
  }
  let start = 0
  for (const end of ends) {
    for (let i = start + 1; i < end - 1; i++) {
      if (!confirmed[i]) continue
      interval(start, i + 1)
      start = i
    }
    interval(start, end)
    start = end
  }
  return output
}

// Motion uses the independent components. Only a full effect box needs edge constraints.
export function mixBox(
  raw: Box,
  candidates: Float32Array,
  index: number,
  settings: SmoothingSettings,
  bounds?: { width: number; height: number },
): Box {
  const k = 4 * index
  const { positionSmoothing, sizeSmoothing } = settings
  if (!Number.isFinite(candidates[k]) || !(positionSmoothing || sizeSmoothing)) return raw
  const alpha = positionSmoothing / 100,
    beta = sizeSmoothing / 100
  function axis(i: number, limit?: number) {
    const center = raw[i] + raw[i + 2] / 2
    let p = center + alpha * (candidates[k + i] - center)
    const length = raw[i + 2]
    let size = beta
      ? Math.exp(Math.log(length) + beta * (candidates[k + i + 2] - Math.log(length)))
      : length
    if (limit !== undefined) {
      if (beta) size = Math.min(size, alpha ? limit : 2 * Math.min(center, limit - center))
      if (alpha) p = Math.max(size / 2, Math.min(limit - size / 2, p))
    }
    return [p - size / 2, size]
  }
  const [x, w] = axis(0, bounds?.width)
  const [y, h] = axis(1, bounds?.height)
  return [x, y, w, h]
}

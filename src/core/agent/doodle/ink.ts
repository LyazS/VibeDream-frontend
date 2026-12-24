import type { Note, Point, Rect, Layout } from './location'

export const yellow = '#ffdc58'
export type Brush = { color: string; width: number }
export const defaultBrush: Brush = { color: yellow, width: 4.5 }
type Sample = Point & { pressure: number }
export type Stroke = Brush & { points: Sample[] }
export type Drawing = { strokes: Stroke[]; notes: Note[] }
export type Source = 'keyboard' | 'pointer'

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

/** 只在抬起时认定为点击，第二次按下仍然可以直接拖动画线。 */
export class TapPair {
  private last?: { source: Source; start: number; point?: Point }

  reset() {
    this.last = undefined
  }

  tap(source: Source, start: number, end: number, point?: Point) {
    const prev = this.last
    this.reset()
    if (end - start > 320) return false
    if (
      prev?.source === source &&
      start - prev.start <= 320 &&
      ((!prev.point && !point) || (prev.point && point && distance(prev.point, point) <= 7))
    )
      return true
    this.last = { source, start, point }
    return false
  }
}

export function sample({ points }: Stroke, point: Point, elapsed: number, pressure?: number) {
  const last = points.at(-1)
  const length = last ? distance(last, point) : 0
  if (last && !length) return
  const speed = length / Math.max(1, elapsed)
  const target = pressure ? 0.36 + pressure * 1.25 : 0.42 + 0.98 / (1 + speed * 1.7)
  let weight = last ? 0.6 * last.pressure + 0.4 * target : pressure ? target : 0.88
  const before = points.at(-2)
  if (before && last) {
    const turn =
      ((last.x - before.x) * (point.x - last.x) + (last.y - before.y) * (point.y - last.y)) /
      (distance(before, last) * length)
    weight *= 1 + 0.04 * (1 - turn)
  }
  points.push({ ...point, pressure: weight })
}

function mix(a: Sample, b: Sample, t: number): Sample {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    pressure: a.pressure + (b.pressure - a.pressure) * t,
  }
}

/** 用相邻采样的中点连接二次曲线。短划也细分，收锋的终点始终是实际抬笔点。 */
export function contour({ points, width }: Stroke) {
  if (points.length < 2) return []
  let start = points[0]!
  const path = [{ ...start, length: 0 }]
  let total = 0
  for (let i = 1; i < points.length; i++) {
    const control = points[i]!
    const end = points[i + 1] ? mix(control, points[i + 1]!, 0.5) : control
    const steps = Math.max(
      points.length === 2 ? 12 : 2,
      Math.ceil((distance(start, control) + distance(control, end)) / 2),
    )
    for (let j = 1; j <= steps; j++) {
      const t = j / steps
      const p = mix(mix(start, control, t), mix(control, end, t), t)
      const delta = distance(path.at(-1)!, p)
      if (delta > 0) path.push({ ...p, length: (total += delta) })
    }
    start = end
  }
  const head = Math.min(total * 0.29, width * 4.8)
  const tail = Math.min(total * 0.53, 52)
  return path.map(({ x, y, pressure, length }) => {
    const taper = Math.min(1, length / head, (total - length) / tail)
    return { x, y, radius: (width / 2) * pressure * Math.sin((taper * Math.PI) / 2) }
  })
}

export function paintStroke(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  const path = contour(stroke)
  function paint(factor: number, color: string) {
    ctx.fillStyle = color
    ctx.beginPath()
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!
      const b = path[i]!
      const scale = factor / distance(a, b)
      const nx = (a.y - b.y) * scale
      const ny = (b.x - a.x) * scale
      ctx.moveTo(a.x + nx * a.radius, a.y + ny * a.radius)
      ctx.lineTo(a.x - nx * a.radius, a.y - ny * a.radius)
      ctx.lineTo(b.x - nx * b.radius, b.y - ny * b.radius)
      ctx.lineTo(b.x + nx * b.radius, b.y + ny * b.radius)
      ctx.closePath()
      // 同向填充圆角，急转弯处不会开裂，半透明衬边也只叠一次。
      ctx.moveTo(b.x + factor * b.radius, b.y)
      ctx.arc(b.x, b.y, factor * b.radius, 0, Math.PI * 2)
    }
    ctx.fill()
  }
  paint(1.35, 'rgba(38,24,5,.62)')
  paint(1, stroke.color)
}

export function fit(layout: { width: number; height: number }, width: number, height: number) {
  const scale = Math.min(width / layout.width, height / layout.height)
  const w = layout.width * scale
  const h = layout.height * scale
  return { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h, scale }
}

export function toImage(p: Point, box: Rect & { scale: number }) {
  return {
    x: Math.min(box.width, Math.max(0, p.x - box.x)) / box.scale,
    y: Math.min(box.height, Math.max(0, p.y - box.y)) / box.scale,
  }
}

export function markerCenter(p: Point, size: { width: number; height: number }) {
  return {
    x: Math.max(15, Math.min(p.x, size.width - 15)),
    y: Math.max(15, Math.min(p.y, size.height - 15)),
  }
}

export function paintDrawing(canvas: HTMLCanvasElement, layout: Layout, drawing: Drawing) {
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.save()
  ctx.scale(canvas.width / layout.width, canvas.height / layout.height)
  for (const stroke of drawing.strokes) paintStroke(ctx, stroke)
  for (const note of drawing.notes) {
    const { x, y } = markerCenter(note, layout)
    ctx.fillStyle = yellow
    ctx.strokeStyle = '#302405'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(x, y, 14, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#241c06'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = 'bold 14px system-ui'
    ctx.fillText(String(note.id), x, y, 23)
  }
  ctx.restore()
}

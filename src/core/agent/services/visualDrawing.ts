import {
  AGENT_MAX_IMAGE_EDGE,
  MARK_COLORS,
  MARK_PALETTE,
  type MarkColor,
} from '../constants/visual'
import type { Box, Marker, Point, VisualFrame } from '../visualObservation'
import { encodeAgentCanvas } from './agentImageService'

export type DrawPixels = (ctx: CanvasRenderingContext2D, box: Box, target: Box) => void

export function canvasPixels(source: CanvasImageSource): DrawPixels {
  return (ctx, [l, t, r, b], [x, y, right, bottom]) =>
    ctx.drawImage(source, l, t, r - l, b - t, x, y, right - x, bottom - y)
}

export function displayArea([l, t, r, b]: Box) {
  const left = Math.max(64, String(b).length * 11 + 14)
  const top = 34
  const scale = Math.min(
    (AGENT_MAX_IMAGE_EDGE - left) / (r - l),
    (AGENT_MAX_IMAGE_EDGE - top) / (b - t),
    Math.max(1, Math.min(16, Math.round(960 / Math.max(r - l, b - t)))),
  )
  const width = (r - l) * scale
  const height = (b - t) * scale
  const map = ([x, y]: Point): Point => [left + (x - l) * scale, top + (y - t) * scale]
  return { left, top, width, height, scale, map }
}

/** 选取不小于最小标签间距的 1、2、5 × 10^n 整数刻度。 */
export function rulerStep(spacing: number, scale: number) {
  const min = Math.max(1, spacing / scale)
  const power = 10 ** Math.floor(Math.log10(min))
  return [1, 2, 5, 10].find((n) => n * power >= min)! * power
}

function drawRulers(
  ctx: CanvasRenderingContext2D,
  [l, t, r, b]: Box,
  area: ReturnType<typeof displayArea>,
) {
  const { left, top, width, height, scale, map } = area
  ctx.fillStyle = '#202124'
  ctx.fillRect(0, 0, ctx.canvas.width, top)
  ctx.fillRect(0, top, left, height)
  ctx.fillStyle = '#fff'
  ctx.font = '16px monospace'
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  const labelWidth = String(r).length * 10
  const stepX = rulerStep(labelWidth + 22, scale)
  for (let x = l; x < r; x += stepX) {
    const [u] = map([x, t])
    if (x !== l && u + labelWidth / 2 > left + width) break
    ctx.fillRect(u - 1, top - 8, 2, 8)
    for (let i = 1; i < 5 && x + (i * stepX) / 5 < r && stepX % 5 === 0; i++) {
      ctx.fillRect(map([x + (i * stepX) / 5, t])[0] - 0.5, top - 4, 1, 4)
    }
    ctx.fillText(String(x), Math.min(u, ctx.canvas.width - labelWidth / 2 - 2), 13)
  }
  ctx.textAlign = 'right'
  const stepY = rulerStep(36, scale)
  for (let y = t; y < b; y += stepY) {
    const [, v] = map([l, y])
    if (y !== t && v + 10 > top + height) break
    ctx.fillRect(left - 8, v - 1, 8, 2)
    for (let i = 1; i < 5 && y + (i * stepY) / 5 < b && stepY % 5 === 0; i++) {
      ctx.fillRect(left - 4, map([l, y + (i * stepY) / 5])[1] - 0.5, 4, 1)
    }
    ctx.fillText(String(y), left - 11, v)
  }
}

/** 在原画面上取标记附近的像素，透明像素不参与。使标记与局部像素的平均 RGB 距离最大。 */
function contrastColor(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  area: ReturnType<typeof displayArea>,
): MarkColor {
  const left = Math.max(area.left, Math.floor(x) - 24)
  const top = Math.max(area.top, Math.floor(y) - 24)
  const right = Math.min(ctx.canvas.width, Math.ceil(x) + 24)
  const bottom = Math.min(ctx.canvas.height, Math.ceil(y) + 24)
  const { data } = ctx.getImageData(left, top, right - left, bottom - top)
  let best: MarkColor = 'white'
  let bestScore = 0
  for (const color of MARK_COLORS) {
    const [r, g, b] = MARK_PALETTE[color]
    let score = 0
    for (let i = 0; i < data.length; i += 4) {
      const dr = data[i]! - r
      const dg = data[i + 1]! - g
      const db = data[i + 2]! - b
      score += data[i + 3]! * Math.sqrt(dr * dr + dg * dg + db * db)
    }
    if (score > bestScore) {
      bestScore = score
      best = color
    }
  }
  return best
}

function drawMarker(
  ctx: CanvasRenderingContext2D,
  { point, shape, color }: Marker,
  area: ReturnType<typeof displayArea>,
) {
  const [x, y] = area.map(point)
  const actual = color === 'auto' ? contrastColor(ctx, x, y, area) : color
  const [r, g, b] = MARK_PALETTE[actual]
  // 极小取景框也要看得见标记。尺寸按显示像素计算，不影响原图坐标。
  const radius = Math.max(5, Math.min(16, area.width * 0.4, area.height * 0.4))
  ctx.save()
  ctx.beginPath()
  ctx.rect(area.left, area.top, area.width, area.height)
  ctx.clip()
  ctx.beginPath()
  switch (shape) {
    case 'crosshair':
      for (const direction of [-1, 1]) {
        ctx.moveTo(x + direction * 5, y)
        ctx.lineTo(x + direction * 26, y)
        ctx.moveTo(x, y + direction * 5)
        ctx.lineTo(x, y + direction * 26)
      }
      break
    case 'circle':
      ctx.arc(x, y, radius, 0, 2 * Math.PI)
      break
    case 'diamond':
      ctx.moveTo(x, y - radius)
      ctx.lineTo(x + radius, y)
      ctx.lineTo(x, y + radius)
      ctx.lineTo(x - radius, y)
      ctx.closePath()
      break
    case 'corners':
      for (const dx of [-radius, radius]) {
        for (const dy of [-radius, radius]) {
          ctx.moveTo(x + dx / 2, y + dy)
          ctx.lineTo(x + dx, y + dy)
          ctx.lineTo(x + dx, y + dy / 2)
        }
      }
      break
  }
  ctx.lineJoin = 'round'
  ctx.strokeStyle = actual === 'black' || actual === 'blue' ? '#fff' : '#000'
  ctx.lineWidth = Math.min(8, radius)
  ctx.stroke()
  ctx.strokeStyle = `rgb(${r}, ${g}, ${b})`
  ctx.lineWidth = Math.min(4, radius / 2)
  ctx.stroke()
  ctx.restore()
  return { point, shape, color: actual }
}

export async function drawObservation(
  draw: DrawPixels,
  box: Box,
  marker: Marker | undefined,
  signal: AbortSignal,
) {
  const area = displayArea(box)
  const { left, top, width, height, scale } = area
  const canvas = document.createElement('canvas')
  canvas.width = Math.min(AGENT_MAX_IMAGE_EDGE, left + Math.ceil(width))
  canvas.height = Math.min(AGENT_MAX_IMAGE_EDGE, top + Math.ceil(height))
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法创建观察画布。')
    ctx.imageSmoothingEnabled = scale < 1
    ctx.imageSmoothingQuality = 'high'
    draw(ctx, box, [left, top, left + width, top + height])
    drawRulers(ctx, box, area)
    const rendered = marker && drawMarker(ctx, marker, area)
    const { blob } = await encodeAgentCanvas(canvas, signal)
    return { blob, width: canvas.width, height: canvas.height, scale, marker: rendered }
  } finally {
    canvas.width = canvas.height = 0
  }
}

export function drawTile(
  ctx: CanvasRenderingContext2D,
  draw: DrawPixels,
  { width, height }: VisualFrame,
) {
  const scale = Math.min(ctx.canvas.width / width, ctx.canvas.height / height)
  const x = (ctx.canvas.width - width * scale) / 2
  const y = (ctx.canvas.height - height * scale) / 2
  draw(ctx, [0, 0, width, height], [x, y, x + width * scale, y + height * scale])
}

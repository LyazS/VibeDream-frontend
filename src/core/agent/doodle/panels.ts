import { THUMBNAIL_CONSTANTS } from '@/constants/ThumbnailConstants'
import { DEFAULT_TRACK_PADDING } from '@/constants/TrackConstants'
import {
  EFFECT_ASSET_ICON,
  FOLDER_ICON,
  TRACK_ICONS,
  type IconPath,
} from '@/constants/editorIconPaths'
import { AudioWaveformRenderer } from '@/core/audiowaveform/AudioWaveformRenderer'
import { getTimelineDivisions } from '@/core/utils/timelineDivisions'
import { DOODLE_BACKGROUND } from '../constants/visual'
import { libraryGrid, type LibrarySnapshot, type LibraryItem } from './library'
import { pictureRect, type Layout, type View, type Clip } from './location'

type Context = CanvasRenderingContext2D
const waveformRenderer = new AudioWaveformRenderer()

/** 进入时读取一次编辑器的 CSS 变量，滚动和缩放只绘制 Canvas。 */
export function readPanelStyle(editor: HTMLElement) {
  const style = getComputedStyle(editor)
  const css = (name: string) => style.getPropertyValue('--' + name).trim()
  const stops = (name: string) => [css(name + '-start'), css(name + '-end')] as const
  return {
    background: css('color-bg-secondary'),
    ruler: css('color-bg-primary'),
    border: css('color-border-primary'),
    major: css('color-text-hint'),
    minor: css('color-border-secondary'),
    majorHeight: parseFloat(css('timeline-major-tick')),
    minorHeight: parseFloat(css('timeline-minor-tick')),
    grid: css('color-bg-quaternary'),
    gridOpacity: Number(css('timeline-grid-opacity')),
    frameOpacity: Number(css('timeline-frame-opacity')),
    label: css('color-text-secondary'),
    text: css('color-text-primary'),
    rulerFont: css('font-size-base') + ' monospace',
    trackFont: css('font-size-sm') + ' ' + style.fontFamily,
    assetFont: css('font-size-xs') + ' ' + style.fontFamily,
    accent: css('color-accent-primary'),
    icon: css('timeline-track-icon'),
    video: stops('timeline-video'),
    audio: stops('timeline-audio'),
    effect: stops('timeline-effect'),
    clip: stops('clip-bg'),
    clipFont: '500 ' + css('clip-name-size') + ' ' + style.fontFamily,
    radius: parseFloat(css('clip-border-radius')),
    selection: css('clip-border-selected'),
    selectedClip: [css('color-clip-selected'), css('color-clip-selected-dark')] as const,
  }
}
type PanelStyle = ReturnType<typeof readPanelStyle>

function gradient(
  ctx: Context,
  colors: readonly [string, string],
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const fill = ctx.createLinearGradient(x, y, x + width, y + height)
  fill.addColorStop(0, colors[0])
  fill.addColorStop(1, colors[1])
  return fill
}

function begin(canvas: HTMLCanvasElement, size: { width: number; height: number }, color: string) {
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(canvas.width / size.width, 0, 0, canvas.height / size.height, 0, 0)
  ctx.fillStyle = color
  ctx.fillRect(0, 0, size.width, size.height)
  return ctx
}

export function paintPreview(
  canvas: HTMLCanvasElement,
  layout: Layout,
  view: View,
  source?: HTMLCanvasElement,
) {
  const ctx = begin(canvas, layout.preview, DOODLE_BACKGROUND)
  const { x, y, width, height } = pictureRect(layout, view)
  if (source) ctx.drawImage(source, x, y, width, height)
}

function label(ctx: Context, text: string, x: number, y: number, available: number) {
  if (available < 12) return
  let s = text.slice(0, 100)
  if (s === text && ctx.measureText(s).width <= available) return ctx.fillText(s, x, y)
  while (s && ctx.measureText(s).width > available - 10) s = s.slice(0, -1)
  ctx.fillText(s === text ? s : s + '…', x, y)
}

function drawAssetIcon(
  ctx: Context,
  item: LibraryItem,
  thumb: HTMLImageElement | HTMLCanvasElement | undefined,
  x: number,
  y: number,
  size: number,
) {
  if (thumb) {
    const scale = size / Math.max(thumb.width, thumb.height)
    const w = thumb.width * scale
    const h = thumb.height * scale
    ctx.drawImage(thumb, x - w / 2, y - h / 2, w, h)
    return
  }
  ctx.save()
  ctx.translate(x, y)
  const scale = Math.min(size / 24, 2.25)
  ctx.scale(scale, scale)
  if (item.effect) {
    drawIcon(ctx, EFFECT_ASSET_ICON)
  } else if (item.directory) {
    drawIcon(ctx, FOLDER_ICON)
  } else if (item.audio) {
    ctx.fillStyle = '#96b9f7'
    ctx.fill(new Path2D('M-5 -6 L8 -9 V4 A3.5 3 0 1 1 6 1.3 V-5 L-3 -3 V7 A3.5 3 0 1 1 -5 4.3Z'))
  } else {
    ctx.strokeStyle = '#b8b9c1'
    ctx.lineWidth = 1.4
    ctx.stroke(new Path2D('M-7 -9 H2 L7 -4 V9 H-7Z M2 -9 V-4 H7 M-4 0 H4 M-4 4 H2'))
  }
  ctx.restore()
}

export function paintLibrary(
  canvas: HTMLCanvasElement,
  layout: Layout,
  view: View,
  library: LibrarySnapshot,
  image: (url: string) => HTMLImageElement | undefined,
  style: PanelStyle,
  empty: string,
) {
  const box = layout.library
  const ctx = begin(canvas, box, '#202022')
  const grid = libraryGrid(library, box)
  ctx.textBaseline = 'middle'
  ctx.font = style.trackFont
  ctx.fillStyle = style.label
  ctx.save()
  ctx.translate(20, grid.header / 2)
  ctx.strokeStyle = style.label
  ctx.lineJoin = 'round'
  ctx.stroke(new Path2D('M-6 -1 L0 -6 L6 -1 V6 H2 V1 H-2 V6 H-6Z'))
  ctx.restore()
  const path = library.path.replaceAll('/', ' / ').trim()
  ctx.save()
  ctx.beginPath()
  ctx.rect(34, 0, Math.max(0, box.width - 44), grid.header)
  ctx.clip()
  ctx.fillText(path, Math.min(34, box.width - 10 - ctx.measureText(path).width), grid.header / 2)
  ctx.restore()
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, grid.header, box.width, box.height - grid.header)
  ctx.clip()
  ctx.textAlign = 'center'
  if (!library.items.length) label(ctx, empty, box.width / 2, box.height / 2, box.width - 16)
  for (const { item, x, y, width, height } of grid.visible(view.libraryTop)) {
    if (item.selected) {
      ctx.save()
      ctx.fillStyle = 'rgba(59,130,246,0.1)'
      ctx.strokeStyle = style.accent
      if (!grid.list) ctx.setLineDash([4, 3])
      ctx.beginPath()
      ctx.roundRect(x + 0.5, y + 0.5, width - 1, height - 1, 5)
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }
    const icon = Math.min(grid.icon, Math.max(1, width - 10))
    const cx = x + (grid.list ? 8 + icon / 2 : width / 2)
    const cy = y + 5 + icon / 2
    const thumb = typeof item.thumbnail === 'string' ? image(item.thumbnail) : item.thumbnail
    drawAssetIcon(ctx, item, thumb, cx, cy, icon)
    if (item.badge && !grid.list && icon >= 40) {
      ctx.font = style.assetFont
      const badgeWidth = Math.min(icon, ctx.measureText(item.badge).width + 8)
      const left = cx + icon / 2 - badgeWidth
      ctx.fillStyle = '#101012c9'
      ctx.beginPath()
      ctx.roundRect(left, y + 5, badgeWidth, 15, 3)
      ctx.fill()
      ctx.fillStyle = '#fff'
      ctx.textAlign = 'center'
      label(ctx, item.badge, left + badgeWidth / 2, y + 12.5, badgeWidth - 4)
    }
    ctx.fillStyle = style.text
    ctx.font = grid.list ? style.trackFont : style.assetFont
    ctx.textAlign = grid.list ? 'left' : 'center'
    if (grid.list) label(ctx, item.name, x + icon + 18, y + height / 2, width - icon - 26)
    else label(ctx, item.name, cx, y + height - 16, width - 10)
  }
  ctx.restore()
}

// 只在首次绘制时解析固定路径，滚动和缩放时复用。
const iconPaths = new Map<string, Path2D>()

function drawIcon(ctx: Context, paths: IconPath[], tint = ctx.fillStyle) {
  for (const { d, color = tint, strokeWidth } of paths) {
    let path = iconPaths.get(d)
    if (!path) {
      path = new Path2D(d)
      iconPaths.set(d, path)
    }
    if (strokeWidth) {
      ctx.strokeStyle = color
      ctx.lineWidth = strokeWidth
      ctx.stroke(path)
    } else {
      ctx.fillStyle = color
      ctx.fill(path)
    }
  }
}

function drawAudio(
  ctx: Context,
  audio: NonNullable<Clip['audio']>,
  x: number,
  width: number,
  height: number,
  from: number,
  to: number,
) {
  const { wave, start, end } = audio
  const rate = wave.sampleRate / wave.downsampleFactor
  const samples = ((end - start) * rate) / width
  ctx.fillStyle = waveformRenderer.createGradient(ctx, height)
  for (let i = from; i < to; i += 2) {
    const j = start * rate + (i - x) * samples
    let peak = 0
    // 每列限定采样次数，长音频也只处理当前可见的像素。
    for (let k = Math.floor(j); k < j + samples * 2; k += Math.max(1, Math.ceil(samples / 8))) {
      peak = Math.max(peak, wave.maxValues[k] ?? 0, -(wave.minValues[k] ?? 0))
    }
    const h = (peak / 32768) * (height - 10)
    if (h > 0.5) ctx.fillRect(i, height - h, 2, h)
  }
}

function drawClip(
  ctx: Context,
  clip: Clip,
  x: number,
  width: number,
  height: number,
  area: number,
  image: (url: string) => HTMLImageElement | undefined,
  style: PanelStyle,
) {
  const from = Math.max(0, x)
  const to = Math.min(area, x + width)
  if (to <= from) return
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(x, 0, width, height, style.radius)
  ctx.clip()
  const colors = clip.selected ? style.selectedClip : style.clip
  ctx.fillStyle = gradient(ctx, colors, x, 0, width, height)
  ctx.fillRect(from, 0, to - from, height)
  if (clip.audio) drawAudio(ctx, clip.audio, x, width, height, from, to)
  const frames = clip.thumbnails
  if (frames?.length) {
    const step = THUMBNAIL_CONSTANTS.WIDTH
    const thumbHeight = Math.min(THUMBNAIL_CONSTANTS.HEIGHT, height - 16)
    const thumbTop = (height - thumbHeight) / 2 + THUMBNAIL_CONSTANTS.TOP_OFFSET
    let index = 0
    for (let px = x + Math.floor((from - x) / step) * step; px < to; px += step) {
      const fraction = (px - x) / width
      while (index + 1 < frames.length && frames[index + 1]!.fraction <= fraction) index++
      const thumb = image(frames[index]!.url)
      if (!thumb) continue
      const scale = Math.max(step / thumb.naturalWidth, thumbHeight / thumb.naturalHeight)
      const w = step / scale,
        h = thumbHeight / scale
      ctx.drawImage(
        thumb,
        (thumb.naturalWidth - w) / 2,
        (thumb.naturalHeight - h) / 2,
        w,
        h,
        px,
        thumbTop,
        step,
        thumbHeight,
      )
    }
  }
  if (clip.selected) {
    ctx.strokeStyle = style.selection
    ctx.lineWidth = 2
    ctx.stroke()
  }
  ctx.fillStyle = style.text
  ctx.shadowColor = 'rgba(0,0,0,0.8)'
  ctx.shadowBlur = 2
  ctx.shadowOffsetX = ctx.shadowOffsetY = 1
  label(ctx, clip.name, from + 5, 8, to - from - 10)
  ctx.restore()
}

function drawDivisions(
  ctx: Context,
  layout: Layout,
  divisions: ReturnType<typeof getTimelineDivisions>,
  style: PanelStyle,
) {
  const { timeline, header, ruler } = layout
  const width = timeline.width - header
  ctx.save()
  ctx.beginPath()
  ctx.rect(header, 0, width, timeline.height)
  ctx.clip()
  ctx.fillStyle = style.ruler
  ctx.fillRect(header, 0, width, ruler)
  ctx.font = style.rulerFont
  ctx.textAlign = 'center'
  for (const mark of divisions.marks) {
    const x = header + Math.round(mark.position)
    const h = mark.label ? style.majorHeight : style.minorHeight
    ctx.fillStyle = mark.label ? style.major : style.minor
    ctx.fillRect(x, ruler - h, 1, h)
    if (mark.label) {
      ctx.fillStyle = style.label
      ctx.fillText(mark.label, x + 0.5, 12)
    }
  }
  ctx.fillStyle = style.grid
  ctx.fillRect(header, ruler - 1, width, 1)
  for (const line of divisions.grid) {
    ctx.globalAlpha = line.isFrame ? style.frameOpacity : style.gridOpacity
    ctx.fillStyle = line.isFrame ? style.minor : style.grid
    ctx.fillRect(header + Math.round(line.position), ruler, 1, timeline.height - ruler)
  }
  ctx.restore()
}

function drawPlayhead(ctx: Context, x: number, height: number, color: string) {
  ctx.save()
  ctx.fillStyle = color
  ctx.shadowColor = 'rgba(0,0,0,0.5)'
  ctx.shadowBlur = 2
  ctx.fillRect(Math.floor(x), 0, 1, height)
  ctx.beginPath()
  ctx.moveTo(x - 8, 0)
  ctx.lineTo(x + 8, 0)
  ctx.lineTo(x, 10)
  ctx.fill()
  ctx.restore()
}

export function paintTimeline(
  canvas: HTMLCanvasElement,
  layout: Layout,
  view: View,
  image: (url: string) => HTMLImageElement | undefined,
  style: PanelStyle,
) {
  const { timeline, header, ruler, rowHeight, rows, frame, duration } = layout
  const { start, span, top } = view.time
  const ctx = begin(canvas, timeline, style.background)
  const area = timeline.width - header
  const divisions = getTimelineDivisions({
    width: area,
    totalDurationFrames: duration,
    zoomLevel: duration / span,
    scrollOffset: start * (area / span),
    maxVisibleDurationFrames: layout.maxVisibleDurationFrames,
  })
  const { position } = divisions
  ctx.textBaseline = 'middle'
  ctx.fillStyle = style.border
  ctx.fillRect(header - 1, 0, 1, timeline.height)
  ctx.fillRect(0, ruler - 1, header, 1)
  drawDivisions(ctx, layout, divisions, style)

  ctx.save()
  ctx.beginPath()
  ctx.rect(0, ruler, timeline.width, timeline.height - ruler)
  ctx.clip()
  for (const [i, row] of rows.entries()) {
    const y = ruler + i * rowHeight - top
    if (y + rowHeight < ruler || y >= timeline.height) continue
    ctx.fillStyle = style.border
    ctx.fillRect(0, y + rowHeight - 1, timeline.width, 1)
    ctx.fillStyle = gradient(ctx, style[row.type], 0, y, 4, rowHeight)
    ctx.fillRect(0, y, 4, rowHeight - 1)
    ctx.save()
    ctx.translate(20, y + rowHeight / 2)
    drawIcon(ctx, TRACK_ICONS[row.type], style.icon)
    ctx.restore()
    ctx.font = style.trackFont
    ctx.fillStyle = style.text
    label(ctx, row.name, 36, y + rowHeight / 2, header - 42)
    ctx.save()
    ctx.translate(header, y + DEFAULT_TRACK_PADDING)
    ctx.beginPath()
    ctx.rect(0, 0, area, rowHeight)
    ctx.clip()
    ctx.font = style.clipFont
    for (const clip of row.clips) {
      const left = position(clip.start)
      drawClip(
        ctx,
        clip,
        left,
        position(clip.end) - left,
        rowHeight - DEFAULT_TRACK_PADDING * 2,
        area,
        image,
        style,
      )
    }
    ctx.restore()
  }
  ctx.restore()
  const head = position(frame)
  if (head >= 0 && head < area) drawPlayhead(ctx, header + head, timeline.height, style.text)
}

import { TIMELINE_RULER_HEIGHT } from '@/constants/LayoutConstants'
import { getMaxZoomLevelFrames } from '@/core/utils/zoomUtils'
import type { DoodleData } from '../types'
import type { UnifiedTrackType } from '@/core/track/TrackTypes'
import type { WaveformLODData } from '@/core/audiowaveform/types'
import { fit } from './ink'
import { visibleLibrary, type LibrarySnapshot } from './library'

export type Point = { x: number; y: number }
export type Rect = Point & { width: number; height: number }
export interface Note extends Point {
  id: number
  text: string
}

export interface Clip {
  id: string
  name: string
  start: number
  end: number
  selected?: boolean
  thumbnails?: { fraction: number; url: string }[]
  audio?: { wave: WaveformLODData; start: number; end: number }
}

export interface Row {
  id: string
  name: string
  type: UnifiedTrackType
  clips: Clip[]
}

export const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max))

export type PanelVisibility = { library: boolean; timeline: boolean }
const inset = 12

function panelRects(
  timeline: Rect,
  resolution: { width: number; height: number },
  panels: PanelVisibility,
) {
  const gap = 16
  const height = Math.max(1, timeline.y + (panels.timeline ? -gap : timeline.height) - inset)
  const library = { x: timeline.x, y: inset, width: Math.round(timeline.width * 0.27), height }
  const offset = panels.library ? library.width + gap : 0
  const preview = {
    x: timeline.x + offset,
    y: inset,
    width: Math.max(1, timeline.width - offset),
    height,
  }
  return { panels, library, preview, fittedPicture: fit(resolution, preview.width, height) }
}

/** 固定窗口坐标系。所有视图操作只更新取样范围，不改动纸面和工程。 */
export function createLayout(
  width: number,
  height: number,
  resolution: { width: number; height: number },
  rows: Row[],
  frame: number,
  duration: number,
  maxVisibleDurationFrames = duration,
  panels: PanelVisibility = { library: true, timeline: true },
) {
  const margin = Math.min(width / 8, clamp(width * 0.03, 12, 48))
  // 工具栏和提示条浮在纸面上，内容只留窗口边距和面板间距。
  const ruler = TIMELINE_RULER_HEIGHT
  const rowHeight = height < 600 ? 36 : 48
  const contentHeight = ruler + Math.max(1, rows.length) * rowHeight + 6
  const panelHeight = Math.min(Math.max(78, height * 0.29), contentHeight)
  const timeline = {
    x: margin,
    y: height - inset - panelHeight,
    width: width - 2 * margin,
    height: panelHeight,
  }
  const header = Math.min(timeline.width / 3, width < 600 ? 52 : 114)
  return {
    width,
    height,
    resolution,
    ...panelRects(timeline, resolution, panels),
    timeline,
    ruler,
    header,
    rows,
    rowHeight,
    maxTrackScroll: contentHeight - panelHeight,
    frame,
    duration,
    maxVisibleDurationFrames,
  }
}
export type Layout = ReturnType<typeof createLayout>

export function createView(
  layout: Layout,
  zoom: number,
  scroll: number,
  contentWidth: number,
  rowOffset = 0,
) {
  const { duration, maxVisibleDurationFrames } = layout
  const span = clamp(duration / zoom, 1, maxVisibleDurationFrames)
  const start = clamp(
    (scroll * span) / Math.max(1, contentWidth),
    0,
    maxVisibleDurationFrames - span,
  )
  return {
    libraryTop: 0,
    picture: { x: layout.fittedPicture.x, y: layout.fittedPicture.y, zoom: 1 },
    time: { start, span, top: clamp(rowOffset * layout.rowHeight, 0, layout.maxTrackScroll) },
  }
}
export type View = ReturnType<typeof createView>

export function contains(box: Rect, p: Point) {
  return p.x >= box.x && p.y >= box.y && p.x < box.x + box.width && p.y < box.y + box.height
}

/** 画面在预览面板内的实际位置，绘制与圆标定位使用同一矩形。 */
export function pictureRect(layout: Layout, view: View): Rect {
  const { x, y, zoom } = view.picture
  const { width, height } = layout.fittedPicture
  return { x, y, width: width * zoom, height: height * zoom }
}

function constrainPicture(offset: number, viewport: number, size: number) {
  const space = viewport - size
  return space >= 0 ? space / 2 : clamp(offset, space, 0)
}

/** 开合面板只改变底图，尽量保留放大倍数和视口中心所对应的画面位置。 */
export function setPanels(layout: Layout, view: View, panels: PanelVisibility) {
  const before = pictureRect(layout, view)
  const cx = (layout.preview.width / 2 - before.x) / before.width
  const cy = (layout.preview.height / 2 - before.y) / before.height
  Object.assign(layout, panelRects(layout.timeline, layout.resolution, panels))
  const { width, height } = layout.preview
  const after = pictureRect(layout, view)
  view.picture.x = constrainPicture(width / 2 - cx * after.width, width, after.width)
  view.picture.y = constrainPicture(height / 2 - cy * after.height, height, after.height)
}

export function adjustPicture(
  layout: Layout,
  view: View,
  anchor: Point,
  dx: number,
  dy: number,
  factor: number,
) {
  const { preview: box } = layout
  const pic = view.picture
  const zoom = clamp(pic.zoom * factor, 1, 12)
  const ratio = zoom / pic.zoom
  pic.zoom = zoom
  const { width, height } = pictureRect(layout, view)
  pic.x = constrainPicture(pic.x * ratio + (anchor.x - box.x) * (1 - ratio) - dx, box.width, width)
  pic.y = constrainPicture(
    pic.y * ratio + (anchor.y - box.y) * (1 - ratio) - dy,
    box.height,
    height,
  )
}

export function adjustTime(
  layout: Layout,
  view: View,
  anchor: Point,
  dx: number,
  dy: number,
  factor: number,
) {
  const { timeline, header, maxVisibleDurationFrames } = layout
  const width = timeline.width - header
  const time = view.time
  const pivot = clamp((anchor.x - timeline.x - header) / width, 0, 1)
  const minSpan = layout.duration / getMaxZoomLevelFrames(width, layout.duration)
  const span = clamp(
    time.span / factor,
    Math.min(minSpan, maxVisibleDurationFrames),
    maxVisibleDurationFrames,
  )
  time.start = clamp(
    time.start + pivot * (time.span - span) + (dx * span) / width,
    0,
    maxVisibleDurationFrames - span,
  )
  time.span = span
  time.top = clamp(time.top + dy, 0, layout.maxTrackScroll)
}

export function panelAt(layout: Layout, p: Point) {
  if (layout.panels.library && contains(layout.library, p)) return 'library'
  if (layout.panels.timeline && contains(layout.timeline, p)) return 'timeline'
  if (contains(layout.preview, p)) return 'preview'
}

/** 只用来显示编辑注释时的位置提示。 */
export function locate(layout: Layout, view: View, p: Point) {
  const { preview, timeline, header, ruler, rows, rowHeight } = layout
  const { time } = view
  const region = panelAt(layout, p)
  if (region === 'library') return { region } as const
  if (region === 'preview') {
    const picture = pictureRect(layout, view)
    const local = { x: p.x - preview.x, y: p.y - preview.y }
    if (!contains(picture, local)) return
    return { region: 'picture' } as const
  }
  if (region !== 'timeline' || p.x < timeline.x + header) return
  const rowY = p.y - timeline.y - ruler
  const row = rowY < 0 ? undefined : rows[Math.floor((rowY + time.top) / rowHeight)]
  const frame = Math.round(
    time.start + ((p.x - timeline.x - header) * time.span) / (timeline.width - header),
  )
  return { region: 'timeline', frame, trackId: row?.id } as const
}

/** 按绘制时的变换将面板边界映回项目像素，排除画幅外的留白。 */
function visibleCanvas(layout: Layout, view: View): DoodleData['canvas'] {
  const { width, height } = layout.resolution
  const picture = pictureRect(layout, view)
  const x = (px: number) => Math.round(clamp((px - picture.x) / picture.width, 0, 1) * width)
  const y = (py: number) => Math.round(clamp((py - picture.y) / picture.height, 0, 1) * height)
  return {
    width,
    height,
    visible: [x(0), y(0), x(layout.preview.width), y(layout.preview.height)],
  }
}

export function finalizeDoodle(
  layout: Layout,
  view: View,
  notes: readonly Note[],
  library?: LibrarySnapshot,
): DoodleData {
  const { start, span } = view.time
  return {
    frame: layout.frame,
    timeline: layout.panels.timeline
      ? { start: Math.floor(start), end: Math.ceil(start + span) }
      : null,
    ...(layout.panels.library &&
      library && { library: visibleLibrary(library, layout.library, view.libraryTop) }),
    canvas: visibleCanvas(layout, view),
    selectedClips: layout.panels.timeline
      ? layout.rows.flatMap((row) =>
          row.clips.filter((clip) => clip.selected).map(({ id, name }) => ({ id, name })),
        )
      : [],
    annotations: notes.map(({ id, text }) => ({ number: id, text })),
  }
}

import { isValidAgentToolTimecode, parseAgentToolTimecode } from './tools/utils/timecode'
import { framesToTimecode } from '@/core/utils/timeUtils'
import {
  AGENT_VIEW_MAX_FRAME_COUNT,
  AGENT_VIEW_MIN_FRAME_COUNT,
  MARK_COLORS,
  MARK_SHAPES,
  type MarkColor,
  type MarkShape,
} from './constants/visual'

export type Box = [left: number, top: number, right: number, bottom: number]
export type Point = [x: number, y: number]
export type Marker = { point: Point; shape: MarkShape; color: MarkColor | 'auto' }
export type VisualSource =
  | { kind: 'timeline'; projectId: string; recompileVersion?: string }
  | { kind: 'asset'; path: string; assetId: string; mediaType: 'image' | 'video' }
  | { kind: 'attachment'; attachmentId: string }

/** 尺寸一律为方向修正后的整帧尺寸。视频还要核对实际解码时间戳。 */
export type VisualFrame = {
  width: number
  height: number
  frame?: number
  at?: string
  timestamp?: number
}
export type VisualOrigin = { source: VisualSource; version: string }
export type VisualObservation = VisualOrigin &
  (
    | {
        kind: 'single'
        frame: VisualFrame
        box: Box
        point?: Point
        shape?: MarkShape
        color?: MarkColor
      }
    | {
        kind: 'sheet'
        frames: VisualFrame[]
        start: string
        end: string
        requested: number
        columns: number
        rows: number
      }
  )

export function validBox(box: Box, { width, height }: VisualFrame): boolean {
  return (
    Array.isArray(box) &&
    box.length === 4 &&
    box.every(Number.isSafeInteger) &&
    0 <= box[0] &&
    box[0] < box[2] &&
    box[2] <= width &&
    0 <= box[1] &&
    box[1] < box[3] &&
    box[3] <= height
  )
}

export function containsPoint([l, t, r, b]: Box, point: Point): boolean {
  return (
    Array.isArray(point) &&
    point.length === 2 &&
    point.every(Number.isSafeInteger) &&
    l <= point[0] &&
    point[0] < r &&
    t <= point[1] &&
    point[1] < b
  )
}

/** 旧历史即使缺少有效定位数据也可显示，但不可拿来重新取帧。 */
export function isVisualObservation(value: unknown): value is VisualObservation {
  const item = value as VisualObservation | undefined
  if (!item?.source || typeof item.version !== 'string' || !item.version) return false
  const { source } = item
  const id = (v: unknown) => typeof v === 'string' && !!v.trim()
  switch (source.kind) {
    case 'timeline':
      if (!id(source.projectId)) return false
      if (source.recompileVersion !== undefined && !id(source.recompileVersion)) return false
      break
    case 'asset':
      if (
        !id(source.assetId) ||
        typeof source.path !== 'string' ||
        !source.path.startsWith('/') ||
        !['image', 'video'].includes(source.mediaType)
      )
        return false
      break
    case 'attachment':
      if (!id(source.attachmentId)) return false
      break
    default:
      return false
  }
  const video = source.kind === 'asset' && source.mediaType === 'video'
  const timed = video || source.kind === 'timeline'
  const validFrame = (f: VisualFrame) =>
    f &&
    Number.isSafeInteger(f.width) &&
    f.width > 0 &&
    Number.isSafeInteger(f.height) &&
    f.height > 0 &&
    (timed
      ? Number.isSafeInteger(f.frame) && f.frame! >= 0 && f.at === framesToTimecode(f.frame!)
      : f.frame === undefined && f.at === undefined) &&
    (video ? Number.isFinite(f.timestamp) : f.timestamp === undefined)
  if (item.kind === 'single')
    return (
      validFrame(item.frame) &&
      validBox(item.box, item.frame) &&
      (item.point === undefined || containsPoint(item.box, item.point)) &&
      // 旧标点图只有 point，样式固定为白色十字。新记录仅保存最终选定的颜色。
      ((item.shape === undefined && item.color === undefined) ||
        (item.point !== undefined &&
          item.shape !== undefined &&
          MARK_SHAPES.includes(item.shape) &&
          item.color !== undefined &&
          MARK_COLORS.includes(item.color)))
    )
  return (
    item.kind === 'sheet' &&
    !('point' in item || 'shape' in item || 'color' in item) &&
    timed &&
    Array.isArray(item.frames) &&
    item.frames.length > 0 &&
    item.frames.length <= item.requested &&
    Number.isInteger(item.requested) &&
    item.requested >= AGENT_VIEW_MIN_FRAME_COUNT &&
    item.requested <= AGENT_VIEW_MAX_FRAME_COUNT &&
    Number.isSafeInteger(item.columns) &&
    item.columns > 0 &&
    Number.isSafeInteger(item.rows) &&
    item.rows > 0 &&
    item.rows * item.columns >= item.frames.length &&
    typeof item.start === 'string' &&
    typeof item.end === 'string' &&
    isValidAgentToolTimecode(item.start) &&
    isValidAgentToolTimecode(item.end) &&
    item.frames.every(
      (f, i) =>
        validFrame(f) &&
        f.frame! >= parseAgentToolTimecode(item.start) &&
        f.frame! < parseAgentToolTimecode(item.end) &&
        (!i || f.frame! > item.frames[i - 1]!.frame!),
    )
  )
}

export function timelineCoordinates([x, y]: Point, { width, height }: VisualFrame) {
  return { canvasPosition: [x - width / 2, height / 2 - y], shaderUV: [x / width, 1 - y / height] }
}

export function describeObservation(item: VisualObservation, scale = 1): string {
  const { source } = item
  const identity =
    source.kind === 'timeline'
      ? 'timeline'
      : source.kind === 'asset'
        ? 'asset  path=' + JSON.stringify(source.path)
        : 'attachment  attachmentId=' + source.attachmentId
  const frame = item.kind === 'single' ? item.frame : item.frames[0]!
  const size = (f: VisualFrame) => f.width + '×' + f.height
  const parts = ['source=' + identity, 'sizePx=' + size(frame)]
  if (item.kind === 'sheet') {
    const times = item.frames.map((f) => f.at)
    parts.push(
      'range=[' + item.start + ',' + item.end + ')',
      'requested=' + item.requested,
      'drawn=' + times.length,
      'grid=' + item.columns + '×' + item.rows,
      'frames=[' + times.join(',') + ']',
    )
    if (item.frames.some((f) => size(f) !== size(frame)))
      parts.push('frameSizesPx=[' + item.frames.map(size).join(',') + ']')
    parts.push('拼图，下一步用 view_zoom，必填 at（复制 frames 中的一项）和 box。')
  } else {
    if (frame.at !== undefined) parts.push('at=' + frame.at)
    parts.push('box=' + JSON.stringify(item.box))
    if (item.point) {
      parts.push(
        'point=' + JSON.stringify(item.point),
        'shape=' + (item.shape ?? 'crosshair'),
        'color=' + (item.color ?? 'white'),
      )
      if (source.kind === 'timeline') {
        const { canvasPosition, shaderUV } = timelineCoordinates(item.point, frame)
        parts.push(
          'canvasPosition=' + JSON.stringify(canvasPosition),
          'shaderUV=' + JSON.stringify(shaderUV.map((n) => Number(n.toFixed(6)))),
        )
      }
    }
    if (scale > 1) parts.push('displayScale=' + scale + '×（最近邻放大，不增加原图细节）')
    parts.push(
      '单幅图，后续调用不传 at。按上方和左侧最近两条刻度之间的位置读数，深色标尺在画面外。',
    )
  }
  return parts.join('  ')
}

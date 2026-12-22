import { abortable } from '@/core/utils/abortable'
import { AgentSessionStore } from '../runtime/AgentSessionStore'
import {
  containsPoint,
  isVisualObservation,
  validBox,
  type Box,
  type Marker,
} from '../visualObservation'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { readMedia } from './viewMedia'
import { readTimeline } from './viewTimeline'
import { runViewTool, staleObservation, viewError, type Selection } from './viewShared'

type DetailArgs = { imageId: string; box: Box; at?: string } & Partial<Marker>

function detail(
  tool: 'view_zoom' | 'mark_point',
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  return runViewTool<DetailArgs>(tool, args, context, async (request, view) => {
    const { imageId, box, point, at, shape = 'crosshair', color = 'auto' } = request
    const { userId, projectId, sessionId } = context
    const image = await abortable(
      new AgentSessionStore().readImage({ id: sessionId, userId, projectId }, imageId, {
        requireToolReference: true,
      }),
      view.signal,
    )
    view.check()
    if (image?.recordKind !== 'tool_image')
      throw viewError(
        'observation_not_found',
        '请先用 view_media 或 view_timeline 观察，并复制当前会话已提交的 imageId。',
      )
    const item = image.observation
    if (!isVisualObservation(item)) throw staleObservation()
    const { version, source } = item
    if (source.kind === 'timeline' && source.projectId !== projectId) throw staleObservation()
    const frame = item.kind === 'single' ? item.frame : item.frames.find((f) => f.at === at)
    if (item.kind === 'sheet' && (!frame || tool === 'mark_point')) {
      const times = item.frames.map((f) => f.at)
      throw viewError(
        'frame_selection_required',
        '拼图请先用 view_zoom 选帧，at 可选 ' + times.join(', ') + '。',
      )
    }
    if (!frame) throw staleObservation()
    if (item.kind === 'single' && at !== undefined)
      throw viewError('invalid_arguments', '单幅图禁止使用 at。')
    if (!validBox(box, frame))
      throw viewError(
        'invalid_arguments',
        `box 必须为整数 [l,t,r,b]，0 ≤ l < r ≤ ${frame.width}，0 ≤ t < b ≤ ${frame.height}。`,
      )
    if (point && !containsPoint(box, point))
      throw viewError(
        'invalid_arguments',
        `point 必须为整数 [x,y]，${box[0]} ≤ x < ${box[2]}，${box[1]} ≤ y < ${box[3]}。`,
      )
    const selection: Selection = { imageId, version, source, frame, box }
    if (point) {
      selection.marker = { point, shape, color }
    } else if (item.kind === 'single' && item.point && containsPoint(box, item.point)) {
      selection.marker = {
        point: item.point,
        shape: item.shape ?? 'crosshair',
        color: item.color ?? 'white',
      }
    }
    const timing = frame.at === undefined ? {} : { at: frame.at }
    return source.kind === 'timeline'
      ? readTimeline(timing, view, selection)
      : readMedia({ source, ...timing }, view, selection)
  })
}

/** @deprecated 仅供旧模式兼容。PTC 请用 cv.crop、cv.resize 和 show。 */
export const viewZoomTool: ToolDefinition = {
  name: 'view_zoom',
  execute: (args, context) => detail('view_zoom', args, context),
}
/** @deprecated 仅供旧模式兼容。PTC 请用 cv.line、cv.circle 和 show。 */
export const markPointTool: ToolDefinition = {
  name: 'mark_point',
  execute: (args, context) => detail('mark_point', args, context),
}

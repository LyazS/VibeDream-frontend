import Ajv from 'ajv'
import { FRAME_RATE } from '@/constants/TimeConstants'
import { framesToTimecode } from '@/core/utils/timeUtils'
import { viewMediaDefinition } from '../runtime/toolDefinitions/viewMedia'
import { viewTimelineDefinition } from '../runtime/toolDefinitions/viewTimeline'
import { viewZoomDefinition } from '../runtime/toolDefinitions/viewZoom'
import { markPointDefinition } from '../runtime/toolDefinitions/markPoint'
import {
  AgentImageSourceError,
  encodeAgentCanvas,
  isAgentImageSourceMissing,
} from '../services/agentImageService'
import { drawObservation, drawTile, type DrawPixels } from '../services/visualDrawing'
import {
  AGENT_MAX_IMAGE_EDGE,
  AGENT_VIEW_DEFAULT_FRAME_COUNT,
  AGENT_VIEW_MAX_FRAME_COUNT,
} from '../constants/visual'
import {
  describeObservation,
  type Box,
  type Marker,
  type VisualFrame,
  type VisualOrigin,
  type VisualObservation,
} from '../visualObservation'
import type { ToolExecutionContext, ToolImageInput, ToolResult } from './types'
import { buildToolException } from './utils/result'
import { isValidAgentToolTimecode, parseAgentToolTimecode } from './utils/timecode'
import { useUnifiedStore } from '@/core/unifiedStore'

export type ViewOptions = {
  at?: string
  timeRange?: { start: string; end: string; frameCount?: number }
}
export type ViewMediaItem = ViewOptions & {
  source: { kind: 'attachment'; attachmentId: string } | { kind: 'asset'; path: string }
}

export type Selection = VisualOrigin & {
  imageId: string
  frame: VisualFrame
  box: Box
  marker?: Marker
}
export interface ViewExecution {
  context: ToolExecutionContext
  signal: AbortSignal
  check: () => void
  verifySource?: () => void
}

const ajv = new Ajv({ strict: false })
const validators = {
  view_media: ajv.compile(viewMediaDefinition.parameters),
  view_timeline: ajv.compile(viewTimelineDefinition.parameters),
  view_zoom: ajv.compile(viewZoomDefinition.parameters),
  mark_point: ajv.compile(markPointDefinition.parameters),
}

export function viewError(code: string, message: string): Error {
  return Object.assign(new Error(message), { toolCode: code })
}

export function staleObservation() {
  return viewError(
    'observation_stale',
    '无法验证原画面或来源已变化。请重新调用 view_media 或 view_timeline。',
  )
}

export async function singleImage(
  view: ViewExecution,
  origin: VisualOrigin,
  frame: VisualFrame,
  draw: DrawPixels,
  selection?: Selection,
): Promise<ToolImageInput> {
  if (
    selection &&
    (origin.version !== selection.version ||
      frame.width !== selection.frame.width ||
      frame.height !== selection.frame.height ||
      frame.frame !== selection.frame.frame ||
      frame.timestamp !== selection.frame.timestamp)
  )
    throw staleObservation()
  const box: Box = selection?.box ?? [0, 0, frame.width, frame.height]
  const { scale, marker, ...image } = await drawObservation(
    draw,
    box,
    selection?.marker,
    view.signal,
  )
  const observation: VisualObservation = {
    ...origin,
    kind: 'single',
    frame,
    box,
    ...marker,
  }
  return { ...image, observation, description: describeObservation(observation, scale) }
}

function requestedFrameCount({ timeRange }: ViewOptions): number {
  return timeRange ? (timeRange.frameCount ?? AGENT_VIEW_DEFAULT_FRAME_COUNT) : 1
}

/**
 * 1～25 帧对应的 contact sheet 网格：索引是帧数减一，值为 [列数, 行数]。
 * 生成规则见 test/agent-view-tools.test.ts 的派生用例：优先接近正方形，空格有轻微惩罚，
 * 并列时取更多列；不在这里计算是因为取值域固定，查表比浮点打分更易读、也不会有并列抖动。
 */
const CONTACT_SHEET_GRIDS: readonly (readonly [columns: number, rows: number])[] = [
  [1, 1], // 1
  [2, 2], // 2
  [2, 2], // 3
  [2, 2], // 4
  [3, 2], // 5
  [3, 2], // 6
  [3, 3], // 7
  [3, 3], // 8
  [3, 3], // 9
  [4, 3], // 10
  [4, 3], // 11
  [4, 3], // 12
  [4, 4], // 13
  [4, 4], // 14
  [4, 4], // 15
  [4, 4], // 16
  [5, 4], // 17
  [5, 4], // 18
  [5, 4], // 19
  [5, 4], // 20
  [5, 5], // 21
  [5, 5], // 22
  [5, 5], // 23
  [5, 5], // 24
  [5, 5], // 25
]

/** 按帧数查询近正方形网格；帧数超出 1～25 说明调用方传了无效的采样结果。 */
export function viewContactSheetGrid(frameCount: number): { rows: number; columns: number } {
  const grid = Number.isInteger(frameCount) ? CONTACT_SHEET_GRIDS[frameCount - 1] : undefined
  if (!grid) {
    throw new Error(`contact sheet frame count must be between 1 and ${AGENT_VIEW_MAX_FRAME_COUNT}`)
  }
  return { rows: grid[1], columns: grid[0] }
}

/** 创建逐帧写入的 contact sheet；每帧写入后即可释放其解码资源。 */
export function createViewContactSheet(frames: VisualFrame[], view: ViewExecution) {
  const { signal, check } = view
  const sourceSize = frames[0]!
  const { rows, columns } = viewContactSheetGrid(frames.length)
  const gap = 4
  const maxCellWidth = Math.max(
    1,
    Math.floor((AGENT_MAX_IMAGE_EDGE - gap * (columns - 1)) / columns),
  )
  const maxCellHeight = Math.max(1, Math.floor((AGENT_MAX_IMAGE_EDGE - gap * (rows - 1)) / rows))
  const sourceAspectRatio = sourceSize.width / sourceSize.height
  if (!Number.isFinite(sourceAspectRatio) || sourceAspectRatio <= 0)
    throw viewError('frame_unavailable', '素材画面尺寸不可用。')
  const preliminaryLabelHeight = Math.min(48, Math.max(24, Math.round(maxCellWidth * 0.08)))
  const cellWidth = Math.max(
    1,
    Math.min(
      maxCellWidth,
      Math.floor((maxCellHeight - preliminaryLabelHeight) * sourceAspectRatio),
    ),
  )
  const labelHeight = Math.min(48, Math.max(24, Math.round(cellWidth * 0.08)))
  const frameHeight = Math.max(
    1,
    Math.min(Math.round(cellWidth / sourceAspectRatio), maxCellHeight - labelHeight),
  )
  const canvas = document.createElement('canvas')
  const tile = document.createElement('canvas')
  canvas.width = columns * cellWidth + (columns - 1) * gap
  canvas.height = rows * (frameHeight + labelHeight) + (rows - 1) * gap
  tile.width = cellWidth
  tile.height = frameHeight
  const context = canvas.getContext('2d'),
    tileContext = tile.getContext('2d')
  if (!context || !tileContext) throw viewError('frame_unavailable', '无法创建观察画布。')
  context.fillStyle = '#202124'
  context.fillRect(0, 0, canvas.width, canvas.height)
  let nextIndex = 0,
    closed = false

  const drawFrame = (index: number, draw: DrawPixels) => {
    check()
    if (closed || index !== nextIndex || index >= frames.length)
      throw viewError('context_expired', '观察画布已失效。')
    const frame = frames[index]!
    tileContext.clearRect(0, 0, tile.width, tile.height)
    tileContext.fillStyle = '#202124'
    tileContext.fillRect(0, 0, tile.width, tile.height)
    drawTile(tileContext, draw, frame)
    check()
    const column = index % columns,
      row = Math.floor(index / columns),
      x = column * (cellWidth + gap),
      y = row * (frameHeight + labelHeight + gap)
    context.drawImage(tile, x, y)
    context.fillStyle = '#202124'
    context.fillRect(x, y + frameHeight, cellWidth, labelHeight)
    context.fillStyle = '#ffffff'
    context.font = `${Math.min(24, Math.max(12, Math.round(labelHeight * 0.45)))}px monospace`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText(frame.at!, x + cellWidth / 2, y + frameHeight + labelHeight / 2)
    nextIndex += 1
  }

  return {
    drawFrame,
    async encode(item: ViewOptions, origin: VisualOrigin): Promise<ToolImageInput> {
      check()
      if (!item.timeRange || nextIndex !== frames.length)
        throw viewError('frame_unavailable', '拼图尚未完成所有帧。')
      const { blob } = await encodeAgentCanvas(canvas, signal)
      const { start, end } = item.timeRange
      const observation: VisualObservation = {
        ...origin,
        kind: 'sheet',
        frames,
        start,
        end,
        requested: requestedFrameCount(item),
        rows,
        columns,
      }
      return {
        blob,
        width: canvas.width,
        height: canvas.height,
        observation,
        description: describeObservation(observation),
      }
    },
    dispose() {
      if (closed) return
      closed = true
      canvas.width = canvas.height = 0
      tile.width = tile.height = 0
    },
  }
}

/** 按统一帧率生成观察帧号；duration 使用同一帧单位，时间范围为左闭右开区间。 */
export function viewSampleFrames(item: ViewOptions, duration: number): number[] {
  const parse = (value: string) => {
    if (!isValidAgentToolTimecode(value))
      throw viewError('invalid_arguments', `时间码必须为 HH:MM:SS+FF（${FRAME_RATE} fps）。`)
    return parseAgentToolTimecode(value)
  }
  if (!Number.isFinite(duration) || duration <= 0)
    throw viewError('frame_unavailable', '来源没有可渲染画面。')
  const durationDescription = framesToTimecode(Math.max(0, Math.ceil(duration)))
  if (item.at !== undefined) {
    const at = parse(item.at)
    if (at >= duration)
      throw viewError(
        'time_out_of_range',
        `at 必须位于来源有效范围内；来源有效时长为 ${durationDescription}。`,
      )
    return [at]
  }
  if (!item.timeRange)
    throw viewError('invalid_arguments', '视频和时间轴必须指定 at 或 timeRange。')
  const start = parse(item.timeRange.start),
    end = parse(item.timeRange.end)
  if (start >= end || end > duration)
    throw viewError(
      'time_out_of_range',
      `timeRange 必须满足 0 <= start < end <= duration；来源有效时长为 ${durationDescription}。`,
    )
  const count = requestedFrameCount(item)
  // 最后一帧必须小于 end；短区间舍入后可能重合，按帧号去重。
  return [
    ...new Set(
      Array.from({ length: count }, (_, i) =>
        Math.round(start + ((end - 1 - start) * i) / (count - 1)),
      ),
    ),
  ]
}

/** 在所有异步解码、编码和资源释放结束后，复核来源及会话，再一次性暂存。 */
export async function runViewTool<T>(
  tool: keyof typeof validators,
  args: Record<string, unknown>,
  context: ToolExecutionContext,
  read: (item: T, view: ViewExecution) => Promise<ToolImageInput>,
): Promise<ToolResult> {
  const deadline = AbortSignal.timeout(60_000)
  const signal = AbortSignal.any([context.signal, deadline])
  const store = useUnifiedStore()
  const check = () => {
    signal.throwIfAborted()
    if (!context.isCurrent() || store.projectId !== context.projectId)
      throw viewError('context_expired', '观察的执行归属已失效。')
  }
  const view: ViewExecution = { context, signal, check }
  try {
    check()
    const validate = validators[tool]
    if (!validate(args)) throw viewError('invalid_arguments', ajv.errorsText(validate.errors))
    const image = await read(args as T, view)
    check()
    view.verifySource?.()
    if (!context.stageImage) throw viewError('context_expired', '工具图片暂存入口不可用。')
    return { success: true, output: '', attachIds: [context.stageImage(image)] }
  } catch (error) {
    if (context.signal.aborted)
      return buildToolException(tool, viewError('cancelled', '观察已取消。'))
    if (deadline.aborted || (error instanceof Error && error.name === 'TimeoutError'))
      return buildToolException(tool, viewError('timeout', '观察超时。'))
    if (error instanceof AgentImageSourceError || isAgentImageSourceMissing(error))
      return buildToolException(tool, viewError('file_missing', '原始文件不存在，请先恢复文件。'))
    if (error instanceof Error && !('toolCode' in error))
      return buildToolException(
        tool,
        viewError(
          'code' in error && typeof error.code === 'string' ? error.code : 'frame_unavailable',
          error.message,
        ),
      )
    return buildToolException(tool, error)
  }
}

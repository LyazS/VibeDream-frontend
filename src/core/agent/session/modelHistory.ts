import {
  pathText,
  playheadLine,
  selectedClipLine,
  timelineRangeLine,
} from '../prompts/contextMarkdown'
import { executionSummary } from '../ptc/summary'
import type { RunOutput } from '../ptc/sdk.generated'
import { environmentReset, highMemorySummary, type PtcMemory } from '../ptc/memory'
import type { ResolvedAgentImage } from '../services/agentImageService'
import type { ModelMessage, ImageContentPart, TextContentPart } from '../transport/AgentClient'
import {
  AgentMessageRole,
  getMessageText,
  MessagePartType,
  type DoodleData,
  type AgentMessage,
  type TextPart,
  type ToolCallPart,
} from '../types'
import { copyToolCall, toolCalls } from './messages'

/** 只在请求中说明缺失原因。未答的提问没有真实回答，不能加上 [ASK_RESULT]。 */
function missingToolResultText(call: ToolCallPart) {
  if (call.tool_name === 'ask_user') return '用户未回复'
  return '未提供工具调用结果，执行情况未知。请先检查当前工程状态，避免重复执行。'
}

type Content = (TextContentPart | ImageContentPart)[]
type Images = ReadonlyMap<string, ResolvedAgentImage>

/** 后端要求历史调用仍在本次工具表内。切换入口时只调整发给模型的副本，
 * 在图片预算和上传前移除不再开放的调用及其结果，保留用户消息和助手正文。 */
export function messagesForTools(
  messages: AgentMessage[],
  definitions: readonly { name: string }[],
) {
  const allowed = new Set(definitions.map((tool) => tool.name))
  const filtered: AgentMessage[] = []
  for (const message of messages) {
    if (message.role === 'tool' && message.toolName && !allowed.has(message.toolName)) continue
    if (message.role === 'assistant' && toolCalls(message).some((c) => !allowed.has(c.tool_name))) {
      filtered.push({
        ...message,
        parts: [
          ...message.parts.filter(
            (p) => p.type !== MessagePartType.TOOL_CALL || allowed.has(p.tool_name),
          ),
          {
            type: MessagePartType.TEXT,
            text: '历史工具已停用，调用和结果已省略。操作可能已提交，请核对工程状态。',
          },
        ],
      })
    } else if (message.jsRuntime && !allowed.has('run_js')) {
      filtered.push({ ...message, jsRuntime: undefined })
    } else filtered.push(message)
  }
  return filtered
}

/** 已废弃的直接观察工具和评测入口仍通过图片 ID 引用历史画面。 */
export function toolImageDescription(id: string, description: string) {
  return `imageId=${id}  ${description}`
}

const missingPreview = '（历史预览图不可用）'

/** 工具图携带观察描述，用户图携带附件标识和原图状态。图片缺失时仅替换对应部件。 */
function imageContent(id: string, images: Images, source: 'tool' | 'user' | 'run_js'): Content {
  const image = images.get(id) ?? { kind: 'unavailable', reason: 'record_missing' }
  if (source !== 'user') {
    if (image.kind === 'unavailable' || image.recordKind !== 'tool_image')
      return [{ type: 'text', text: missingPreview }]
    return [
      { type: 'image', image: image.upload },
      {
        type: 'text',
        text:
          source === 'run_js'
            ? '上图：' + image.description
            : toolImageDescription(id, image.description),
      },
    ]
  }
  const identity = `attachmentId=${encodeURIComponent(id)}, name=${encodeURIComponent(image.fileName ?? 'unknown')}`
  if (image.kind === 'unavailable')
    return [
      { type: 'text', text: `[ATTACHMENT ${identity}, original=missing, reason=${image.reason}]` },
    ]
  return [
    { type: 'image', image: image.upload },
    { type: 'text', text: `[ATTACHMENT ${identity}, original=${image.source}]` },
  ]
}

// 只缓存已提交的本地结果。图片可用性、预算和内存提醒在每次请求中重新判定。
const scriptResults = new WeakMap<TextPart, RunOutput>()

function scriptResult(message: AgentMessage) {
  const part = message.parts.at(-1)
  if (part?.type !== MessagePartType.TEXT || !part.text.startsWith('{')) return
  const cached = scriptResults.get(part)
  if (cached) return cached
  try {
    const output = JSON.parse(part.text) as RunOutput
    if (
      !output.runtime?.state ||
      !Array.isArray(output.shown) ||
      !Array.isArray(output.changes) ||
      (message.toolSuccess === false && !output.failure)
    )
      return
    scriptResults.set(part, output)
    return output
  } catch {
    // 旧记录、参数校验错误等可能不符合 RunOutput，原样发送。
    return
  }
}

function scriptContent(message: AgentMessage, output: RunOutput, images: Images): Content {
  const content: Content = []
  // toolResultMessage 按附件顺序存放图片，末项是 RunOutput。预算省略时原位保留提示。
  const attachments = message.parts.slice(0, -1)
  let printed = ''
  function flush() {
    if (printed) content.push({ type: 'text', text: printed })
    printed = ''
  }
  for (const item of output.shown) {
    if (item.type !== 'image') {
      // 旧历史可能按参数分别保存 JSON，新记录每次 print 已带结尾换行。
      printed += item.type === 'text' ? item.text : JSON.stringify(item.value) + '\n'
      continue
    }
    flush()
    const part = attachments[item.attachmentIndex]
    if (part?.type === MessagePartType.IMAGE)
      content.push(...imageContent(part.attachmentId, images, 'run_js'))
    else
      content.push({
        type: 'text',
        text: part?.type === MessagePartType.TEXT ? part.text : missingPreview,
      })
  }
  flush()
  return content
}

/** 重载后只有历史、没有 Worker。已记入输入或工具结果的重置不重复提示。 */
export function inputRuntime(
  messages: readonly AgentMessage[],
  current?: AgentMessage['jsRuntime'],
): AgentMessage['jsRuntime'] {
  if (current) return current
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.jsRuntime) return message.jsRuntime === 'reset' ? undefined : 'reset'
    if (message.role !== 'tool' || message.toolName !== 'run_js') continue
    const state = scriptResult(message)?.runtime.state
    if (state) return state === 'ready' ? 'reset' : undefined
  }
}

/** 只描述定稿时的视图。缺图时避免把注释误配到前一张图片。 */
export function describeDoodle(data: DoodleData, image: 'attached' | 'missing' | 'omitted') {
  const { frame, timeline, library, canvas, selectedClips, annotations } = data
  const regions = library
    ? timeline
      ? '资产库、画面和时间轴'
      : '资产库和画面'
    : timeline
      ? '画面和时间轴'
      : '画面'
  const intro = {
    attached: `上图为用户在${regions}上的涂鸦，以下信息对应图片定稿时的状态。`,
    missing: '用户涂鸦（图片不可用）。',
    omitted: '用户涂鸦（本次未附图）。',
  }
  const lines = [
    '# 涂鸦上下文',
    '',
    intro[image],
    '',
    playheadLine(frame),
    ...(timeline ? [timelineRangeLine(timeline.start, timeline.end)] : []),
    `- 画布分辨率：${canvas.width} × ${canvas.height}`,
    `- 画布可视范围（左、上、右、下）：[${canvas.visible.join(', ')}]`,
  ]
  if (timeline) {
    lines.push(selectedClips.length ? '- 选中片段：' : '- 选中片段：无')
    for (const { name, id } of selectedClips) lines.push(selectedClipLine(id, name))
  }
  if (library) {
    lines.push(`- 资产库目录：${pathText(library.path)}`)
    lines.push(library.items.length ? '- 可见资产（从左到右、从上到下）：' : '- 可见资产：无')
    for (const { name, directory, selected } of library.items) {
      const title = name.replace(/[\r\n]+/g, ' ') || '未命名'
      const path = directory ? `${title}/` : title
      lines.push(`  - ${pathText(path)}${selected ? '（已选中）' : ''}`)
    }
  }
  if (annotations.length) {
    lines.push('', '## 标记注释')
    for (const { number, text } of annotations) lines.push('', `### 标记 ${number}`, '', text)
  }
  return lines.join('\n')
}

/** 用户输入和工具结果均按消息部件的写入顺序发送。 */
function messageContent(message: AgentMessage, images: Images): Content {
  const { role, parts, jsRuntime } = message
  // [ASK_RESULT] 是模型协议标记，历史和界面只需要用户实际填写的文本。
  if (role === 'tool' && message.toolName === 'ask_user' && message.submittedVia) {
    const answer: Content = [{ type: 'text', text: `[ASK_RESULT]\n${getMessageText(message)}` }]
    if (jsRuntime === 'reset') answer.push({ type: 'text', text: environmentReset })
    return answer
  }
  return parts.flatMap((part): Content => {
    if (part.type === MessagePartType.DOODLE && role === AgentMessageRole.USER) {
      const image = images.get(part.attachmentId)
      if (image?.kind !== 'image' || image.recordKind !== 'user_attachment')
        return [{ type: 'text', text: describeDoodle(part, 'missing') }]
      return [
        { type: 'image', image: image.upload },
        { type: 'text', text: describeDoodle(part, 'attached') },
      ]
    }
    if (part.type === MessagePartType.TEXT) {
      if (!part.text && parts.some((p) => p.type === MessagePartType.DOODLE)) return []
      return [{ type: 'text', text: part.text }]
    }
    if (
      part.type === MessagePartType.IMAGE &&
      part.attachmentId &&
      role !== AgentMessageRole.ASSISTANT
    )
      return imageContent(
        part.attachmentId,
        images,
        message.toolName === 'run_js' ? 'run_js' : role,
      )
    // 使用发送该条消息时的工程快照，避免后续时间轴和选择变化改写历史语境。
    if (
      role === AgentMessageRole.USER &&
      part.type === MessagePartType.BACKGROUND_CONTEXT &&
      part.text.trim()
    ) {
      const runtime =
        jsRuntime === 'reset' ? environmentReset : jsRuntime && highMemorySummary(jsRuntime)
      return [{ type: 'text', text: runtime ? part.text + '\n\n' + runtime : part.text }]
    }
    return []
  })
}

/**
 * 将本地会话转换为本次模型请求的消息序列，保留原始历史供界面展示。
 * 失败或取消的助手回复可能只有部分输出，因此只发送已完成的助手回复及其配对结果。
 */
export function buildModelHistory(
  messages: readonly AgentMessage[],
  images: Images,
  memory?: PtcMemory,
): ModelMessage[] {
  const history: ModelMessage[] = []
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    if (message.role === AgentMessageRole.USER) {
      const content = messageContent(message, images)
      if (content.some((part) => part.type === 'image' || part.text.trim()))
        history.push({ role: 'user', content })
      continue
    }
    if (message.role !== AgentMessageRole.ASSISTANT || message.modelCallStatus !== 'completed')
      continue

    const calls = toolCalls(message)
    const content = message.parts
      .filter((part) => part.type === MessagePartType.TEXT)
      .map((part) => ({ type: 'text' as const, text: part.text }))
    if (!calls.length && !content.some((part) => part.text.trim())) continue
    history.push({
      role: 'assistant',
      content,
      ...(message.reasoning_content !== undefined && {
        reasoning_content: message.reasoning_content,
      }),
      ...(calls.length > 0 && { tool_calls: calls.map(copyToolCall) }),
    })
    if (!calls.length) continue

    // 只消费紧随助手的连续结果段。按调用顺序配对，忽略孤立、重复结果，缺失时仅在请求里补齐。
    const results = new Map<string, AgentMessage>()
    while (messages[index + 1]?.role === 'tool') {
      const result = messages[++index]!
      const id = result.toolCallId
      if (id && result.toolName && !results.has(id)) results.set(id, result)
    }
    // 失败时批内后续调用会被跳过。将内存提醒合入最后一条实际执行的脚本结果。
    for (const call of calls) {
      const result = results.get(call.tool_call_id)
      const output = result?.toolName === 'run_js' ? scriptResult(result) : undefined
      const content: Content = !result
        ? [{ type: 'text', text: missingToolResultText(call) }]
        : output
          ? scriptContent(result, output, images)
          : messageContent(result, images)
      const lastScript = result?.toolName === 'run_js' && result === messages.at(-1)
      const summary = executionSummary(output, lastScript ? memory : undefined)
      if (summary) content.push({ type: 'text', text: summary })
      else if (output && !content.length)
        content.push({ type: 'text', text: '（脚本执行成功，无输出）' })
      history.push({
        role: 'tool',
        tool_call_id: call.tool_call_id,
        name: call.tool_name,
        content,
      })
    }
  }
  return history
}

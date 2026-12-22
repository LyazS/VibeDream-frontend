import type { RunOutput } from '../ptc/sdk.generated'
import { environmentReset, memorySummary, type PtcMemory } from '../ptc/memory'
import type { ResolvedAgentImage } from '../services/agentImageService'
import type { ModelMessage, ImageContentPart, TextContentPart } from '../transport/AgentClient'
import {
  AgentMessageRole,
  getMessageText,
  MessagePartType,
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

export function toolImageDescription(id: string, description: string) {
  return `imageId=${id}  ${description}`
}

/** 工具图携带观察描述，用户图携带附件标识和原图状态。图片缺失时仅替换对应部件。 */
function imageContent(id: string, images: Images, role: 'tool' | 'user'): Content {
  const image = images.get(id) ?? { kind: 'unavailable', reason: 'record_missing' }
  if (role === 'tool') {
    if (image.kind === 'unavailable' || image.recordKind !== 'tool_image')
      return [{ type: 'text', text: `${id}：历史图片不可用，保存的图片记录或 Blob 缺失。` }]
    return [
      { type: 'image', image: image.upload },
      { type: 'text', text: toolImageDescription(id, image.description) },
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

// 已提交的工具正文不可变。图片预算和后续请求复用同一份精简结果，原记录留给界面和统计。
type ScriptResult = { text: string; state?: RunOutput['runtime']['state'] }
const scriptResults = new WeakMap<TextPart, ScriptResult>()

function scriptResult(part: TextPart, success: boolean | undefined): ScriptResult {
  const cached = scriptResults.get(part)
  if (cached !== undefined) return cached
  if (!part.text.startsWith('{')) return part
  try {
    const { runtime, shown, changes, failure } = JSON.parse(part.text) as RunOutput
    if (
      !runtime?.state ||
      !Array.isArray(shown) ||
      !Array.isArray(changes) ||
      (success === false && !failure)
    )
      return part
    const text = JSON.stringify({
      runtime: runtime.state === 'ready' ? undefined : { state: runtime.state },
      shown: shown.length ? shown : undefined,
      changes: changes.length ? changes : undefined,
      failure,
    })
    const result = { text, state: runtime.state }
    scriptResults.set(part, result)
    return result
  } catch {
    // 旧记录、参数校验错误等可能不符合 RunOutput，原样发送。
    return part
  }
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
    const part = message.parts.find((p) => p.type === MessagePartType.TEXT)
    const state = part && scriptResult(part, message.toolSuccess).state
    if (state) return state === 'ready' ? 'reset' : undefined
  }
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
    if (part.type === MessagePartType.TEXT) {
      if (role !== 'tool' || message.toolName !== 'run_js')
        return [{ type: 'text', text: part.text }]
      const result = scriptResult(part, message.toolSuccess)
      const content: Content = [{ type: 'text', text: result.text }]
      if (result.state === 'closed') content.push({ type: 'text', text: environmentReset })
      return content
    }
    if (
      part.type === MessagePartType.IMAGE &&
      part.attachmentId &&
      role !== AgentMessageRole.ASSISTANT
    )
      return imageContent(part.attachmentId, images, role)
    // 使用发送该条消息时的工程快照，避免后续时间轴和选择变化改写历史语境。
    if (
      role === AgentMessageRole.USER &&
      part.type === MessagePartType.BACKGROUND_CONTEXT &&
      part.text.trim()
    ) {
      const context = `[BACKGROUND_CONTEXT]\n用户发送时的工程上下文快照：\n${part.text}`
      const runtime =
        jsRuntime === 'reset' ? environmentReset : jsRuntime && memorySummary(jsRuntime)
      return [{ type: 'text', text: runtime ? context + '\n' + runtime : context }]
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
    for (const call of calls) {
      const result = results.get(call.tool_call_id)
      history.push({
        role: 'tool',
        tool_call_id: call.tool_call_id,
        name: call.tool_name,
        content: result
          ? messageContent(result, images)
          : [{ type: 'text', text: missingToolResultText(call) }],
      })
    }
  }
  // 仅在本批全部工具结算后提醒一次，保留各工具原始 JSON 和历史消息不变。
  const last = history.at(-1)
  if (memory && last?.role === 'tool' && Array.isArray(last.content)) {
    const high = memorySummary(memory, true)
    if (high)
      last.content.push({
        type: 'text',
        text: `内存占用较高（${high}），请及时释放不再需要的资源。`,
      })
  }
  return history
}

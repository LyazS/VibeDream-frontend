import type { ResolvedAgentImage } from '../services/agentImageService'
import type { ModelMessage, ImageContentPart, TextContentPart } from '../transport/AgentClient'
import {
  AgentMessageRole,
  getMessageText,
  MessagePartType,
  type AgentMessage,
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

/** 用户输入和工具结果均按消息部件的写入顺序发送。 */
function messageContent(message: AgentMessage, images: Images): Content {
  const { role, parts } = message
  // [ASK_RESULT] 是模型协议标记，历史和界面只需要用户实际填写的文本。
  if (role === 'tool' && message.toolName === 'ask_user' && message.submittedVia) {
    return [{ type: 'text', text: `[ASK_RESULT]\n${getMessageText(message)}` }]
  }
  return parts.flatMap((part): Content => {
    if (part.type === MessagePartType.TEXT) return [{ type: 'text', text: part.text }]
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
    )
      return [
        { type: 'text', text: `[BACKGROUND_CONTEXT]\n用户发送时的工程上下文快照：\n${part.text}` },
      ]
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
  return history
}

import type { ToolCall } from '../transport/AgentClient'
import { parseRunOutput } from '../ptc/shared/runOutput'
import type { RunOutput } from '../ptc/shared/sdk.generated'
import type { ToolResult } from '../runtime/toolTypes'
import {
  MessagePartType,
  getMessageText,
  type AgentMessage,
  type AgentModelCall,
  type AgentSession,
  type DisplayMessage,
  type InteractiveInterrupt,
  type PendingToolStatus,
  type TextPart,
  type ToolCallPart,
} from '../types'

export function textMessage(role: AgentMessage['role'], text: string): AgentMessage {
  return {
    id: crypto.randomUUID(),
    role,
    parts: [{ type: MessagePartType.TEXT, text }],
    created_at: new Date().toISOString(),
  }
}

/** 按模型声明的顺序读取原始调用，运行状态由界面单独展示。 */
export function toolCalls(message: AgentMessage) {
  return message.parts.filter((part) => part.type === MessagePartType.TOOL_CALL)
}

/** 模型协议是 JSON。保留历史原参数，隔离 Vue 代理和工具可能做的就地修改。 */
export function copyToolCall(part: ToolCallPart): ToolCall {
  return {
    id: part.tool_call_id,
    name: part.tool_name,
    args: JSON.parse(JSON.stringify(part.args)) as ToolCall['args'],
  }
}

/** 从助手消息读取状态和失败原因，界面无需维护另一份调用状态。 */
export function summarizeCall(call?: AgentModelCall | null) {
  if (!call) return null
  const { id, inputMessageId, assistant } = call
  return {
    id,
    ...(call.omittedImages ? { omittedImages: call.omittedImages } : {}),
    inputMessageId,
    assistantMessageId: assistant.id,
    status: assistant.modelCallStatus,
    error: assistant.modelCallError ?? null,
    errorCode: assistant.modelCallErrorCode,
  }
}

// 问题、选项和时间均来自原始调用。仅合法的独立提问显示为问题卡片。
function questionOf(message: AgentMessage): InteractiveInterrupt | null {
  const calls = toolCalls(message)
  const part = calls[0]
  if (calls.length !== 1 || part?.tool_name !== 'ask_user') return null
  const { question, suggested_options } = part.args
  if (
    typeof question !== 'string' ||
    !Array.isArray(suggested_options) ||
    !suggested_options.every((value) => typeof value === 'string')
  )
    return null
  return {
    interaction_id: part.tool_call_id,
    kind: 'ask_user',
    prompt: question,
    options: suggested_options,
    created_at: message.created_at,
  }
}

/** 只允许本次打开工程后发起的问题接收回答。切换会话保留调用，重载历史后没有执行队列。 */
export function pendingQuestion(session: AgentSession) {
  const call = session.latestModelCall
  if (!call?.pendingTools?.size) return null
  const question = questionOf(call.assistant)
  return question && call.pendingTools.get(question.interaction_id) === 'waiting' ? question : null
}

/** 普通消息可以直接展示，保留响应式引用，流式增量无需复制整段历史。 */
function hasNoToolCalls(message: AgentMessage): message is DisplayMessage {
  return message.parts.every((part) => part.type !== MessagePartType.TOOL_CALL)
}

/** 仅为界面组装问题和工具状态。没有结果的历史调用无法判断是否已修改工程。 */
export function displayMessage(
  message: AgentMessage,
  results: Record<string, AgentMessage>,
  pending?: Map<string, PendingToolStatus>,
): DisplayMessage {
  if (hasNoToolCalls(message)) return message

  const interrupt = questionOf(message)
  if (interrupt) {
    const id = interrupt.interaction_id
    const answer = results[id]
    // 校验失败的提问按工具错误展示，等待校验时仍用普通工具条。
    if (answer?.submittedVia || (!answer && pending?.get(id) !== 'queued')) {
      return {
        ...message,
        parts: message.parts.filter((part) => part.type !== MessagePartType.TOOL_CALL),
        interaction: {
          interrupt,
          result: answer?.submittedVia
            ? {
                interaction_id: id,
                kind: 'ask_user',
                answer: getMessageText(answer),
                submitted_via: answer.submittedVia,
                submitted_at: answer.created_at,
              }
            : null,
        },
      }
    }
  }
  return {
    ...message,
    parts: message.parts.map((part) => {
      if (part.type !== MessagePartType.TOOL_CALL) return part
      const result = results[part.tool_call_id]
      const status = result
        ? result.toolSuccess
          ? 'completed'
          : 'failed'
        : (pending?.get(part.tool_call_id) ?? 'unknown')
      return { ...part, status }
    }),
  }
}

/** 评测只读取当前调用中仍在排队、执行或等待回答的工具。 */
export function pendingTools(session: AgentSession) {
  const latest = session.latestModelCall
  if (!latest?.pendingTools?.size) return {}
  const { assistant, pendingTools } = latest
  return Object.fromEntries(
    toolCalls(assistant)
      .filter((part) => pendingTools.has(part.tool_call_id))
      .map((part) => [
        part.tool_call_id,
        {
          userId: session.userId,
          projectId: session.projectId,
          sessionId: session.id,
          modelCallId: latest.id,
          assistantMessageId: assistant.id,
          call: { id: part.tool_call_id, name: part.tool_name, args: part.args },
          status: pendingTools.get(part.tool_call_id)!,
          result: null,
        },
      ]),
  )
}

/** 只构造本次结果。提交成功后由会话模块追加到当前路径末尾。 */
export function toolResultMessage(part: ToolCallPart, result: ToolResult): AgentMessage {
  const text = result.success
    ? result.output
    : result.output || result.error || 'TOOL_EXECUTION_FAILED'
  return {
    id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
    role: 'tool',
    toolCallId: part.tool_call_id,
    toolName: part.tool_name,
    toolSuccess: result.success,
    parts: [
      ...(result.attachIds ?? []).map((ref) => ({
        type: MessagePartType.IMAGE as const,
        attachmentId: ref.image.id,
      })),
      ...(text ? [{ type: MessagePartType.TEXT as const, text }] : []),
    ],
  }
}

// 只缓存本地结果的解析值。图片可用性与预算在每次请求中重新判定。
const scriptResults = new WeakMap<
  TextPart,
  { text: string; success?: boolean; output: RunOutput | null }
>()

/** 普通文本错误返回 undefined，格式不符的结构化结果返回 null，禁止将其原文发给模型。 */
export function scriptResult(message: AgentMessage): RunOutput | null | undefined {
  if (message.toolName !== 'run_js') return
  const part = message.parts.at(-1)
  if (part?.type !== MessagePartType.TEXT) return
  const { text } = part
  if (typeof text !== 'string') return null
  if (!text.trimStart().startsWith('{')) return
  const success = message.toolSuccess
  const cached = scriptResults.get(part)
  if (cached && cached.text === text && cached.success === success) return cached.output
  const output = parseRunOutput(text, success)
  scriptResults.set(part, { text, success, output })
  return output
}

import { AGENT_MAX_IMAGE_COUNT, isAgentInputImage } from '../services/agentImageValidation'
import {
  AgentMessageRole,
  MessagePartType,
  type AgentImage,
  type AgentSession,
  type BackgroundContextPart,
  type InteractionSubmittedVia,
} from '../types'
import { textMessage } from './messages'

/** 输入仅包含提交所需的内容。来源决定保存后是否清空草稿。 */
export interface MessageInput {
  kind: 'draft' | 'direct'
  text: string
  images: readonly AgentImage[]
}

export type QueueMode = 'steer' | 'followUp'

export interface QueuedInput {
  kind: 'queued'
  mode: QueueMode
  id: string
  text: string
  images: readonly AgentImage[]
  context: BackgroundContextPart
  createdAt: string
}

export type AgentInput =
  | QueuedInput
  | MessageInput
  | { kind: 'answer'; toolCallId: string; text: string; via: InteractionSubmittedVia }

/** 草稿和直接发送共用校验。未就绪的附件保留原位置，避免漏发图片或只发送文字。 */
export function prepareMessage(
  session: AgentSession,
  kind: MessageInput['kind'],
  text: string,
  images: readonly (AgentImage | undefined)[],
): MessageInput | null {
  const trimmed = text.trim()
  if (!trimmed && !images.length) return null
  if (images.length > AGENT_MAX_IMAGE_COUNT) return null
  if (!images.every((image): image is AgentImage => !!image && isAgentInputImage(image, session)))
    return null
  return { kind, text: trimmed, images }
}

/** 只为用户消息采集一次工程上下文，图片、文本和快照的顺序即模型看到的顺序。 */
export function userMessage(input: MessageInput | QueuedInput, context: BackgroundContextPart) {
  const message = textMessage(AgentMessageRole.USER, input.text)
  if (input.kind === 'queued') {
    message.id = input.id
    message.created_at = input.createdAt
  }
  message.parts.unshift(
    ...input.images.map(({ id: attachmentId, doodle }) =>
      doodle
        ? { ...doodle, type: MessagePartType.DOODLE as const, attachmentId }
        : { type: MessagePartType.IMAGE as const, attachmentId },
    ),
  )
  message.parts.push(context)
  return message
}

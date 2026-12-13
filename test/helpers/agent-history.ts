import type {
  AgentSessionStore,
  AppendMessageInput,
} from '../../src/core/agent/runtime/AgentSessionStore'
import { createAgentSession, MessagePartType, type AgentSession } from '../../src/core/agent/types'

/** 测试数据按实际顺序逐条追加。默认只提交最后一条消息。 */
export function appendLast(
  sessionStore: AgentSessionStore,
  data: AgentSession,
  images: AppendMessageInput['images'] = [],
) {
  const { id, userId, projectId, createdAt, updatedAt, messages } = data
  return sessionStore.append({
    session: { id, userId, projectId, createdAt, updatedAt },
    message: messages.at(-1)!,
    parentId: messages.at(-2)?.id ?? null,
    images,
  })
}

/** 仅用来准备有多条消息的历史测试数据，给每条消息分配它自己的附件。 */
export async function seedSession(
  sessionStore: AgentSessionStore,
  data: AgentSession,
  images: AppendMessageInput['images'] = [],
) {
  const { id, userId, projectId, createdAt, updatedAt } = data
  let parentId: string | null = null
  for (const message of data.messages) {
    const refs = message.parts.filter((part) => part.type === MessagePartType.IMAGE)
    await sessionStore.append({
      session: { id, userId, projectId, createdAt, updatedAt },
      parentId,
      message,
      images: images.filter((image) => refs.some((ref) => ref.attachmentId === image.id)),
    })
    parentId = message.id
  }
}

/** 测试断言需要完整历史时，显式组合列表和路径读取。 */
export async function readSessions(
  sessionStore: AgentSessionStore,
  userId: string,
  projectId: string,
) {
  const list = await sessionStore.list(userId, projectId)
  return Promise.all(
    list.map(async (entry) => createAgentSession(entry, await sessionStore.loadMessages(entry))),
  )
}

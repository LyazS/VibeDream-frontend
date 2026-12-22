import { isVisualObservation } from '../visualObservation'
import { isAgentToolImage } from '../services/agentImageValidation'
import { indexedDBService } from '@/core/storage/IndexedDBService'
import {
  sessionPreview,
  MessagePartType,
  type AgentAttachment,
  type AgentAttachmentRecord,
  type ProviderUpload,
  type AgentSession,
  type AgentToolImage,
  type AgentUserAttachmentRecord,
  type AgentMessage,
  type AgentMessageRecord,
  type AgentSessionInfo,
  type AgentSessionRecord,
} from '../types'
import { PathResolver } from '@/core/filesystem/core/PathResolver'
import {
  AGENT_MAX_IMAGE_EDGE,
  AGENT_MAX_IMAGE_ORIGINAL_BYTES,
  AGENT_MAX_IMAGE_PIXELS,
} from '../constants/visual'

/** 只复制本次新增的内容，剥离 Vue 代理，避免排队期间数据发生变化。 */
function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function isAttachment(value: unknown): value is AgentAttachment {
  const image = value as Partial<AgentAttachment> | undefined
  const original = image?.original
  const params = image?.conversionParams
  if (
    typeof image?.id !== 'string' ||
    !image.id ||
    typeof image.userId !== 'string' ||
    !image.userId ||
    typeof image.projectId !== 'string' ||
    !image.projectId ||
    !original ||
    !params ||
    typeof original.fileName !== 'string' ||
    !Number.isInteger(original.byteSize) ||
    original.byteSize <= 0 ||
    original.byteSize > AGENT_MAX_IMAGE_ORIGINAL_BYTES ||
    !Number.isInteger(original.width) ||
    !Number.isInteger(original.height) ||
    original.width <= 0 ||
    original.height <= 0 ||
    original.width * original.height > AGENT_MAX_IMAGE_PIXELS ||
    !Number.isInteger(params.width) ||
    !Number.isInteger(params.height) ||
    params.width <= 0 ||
    params.height <= 0 ||
    Math.max(params.width, params.height) > AGENT_MAX_IMAGE_EDGE ||
    params.mimeType !== 'image/webp' ||
    !Number.isFinite(params.quality) ||
    params.quality <= 0 ||
    params.quality > 1
  )
    return false
  try {
    return (
      original.relativePath ===
      new PathResolver().getAgentAttachmentPath(image.projectId, image.id, original.mimeType)
    )
  } catch {
    return false
  }
}

/** 按记录类型选择校验方式，避免将工具观察图当成用户原图处理。 */
function isRecord(value: unknown): value is AgentAttachmentRecord {
  const record = value as Partial<AgentAttachmentRecord> | undefined
  return record?.recordKind === 'user_attachment' ? isAttachment(record) : isAgentToolImage(record)
}

export interface AppendMessageInput {
  // 禁止把包含历史消息的会话对象直接交给存储层。
  session: AgentSessionInfo & { messages?: never }
  message: AgentMessage
  parentId: string | null
  images?: readonly (AgentAttachment | AgentToolImage)[]
  isCurrent?: () => boolean
}

type SessionIdentity = Pick<AgentSession, 'id' | 'userId' | 'projectId'>

/** 只检查新消息引用的图片。附件 ID 不得复用，重复写入由 add 的唯一键约束拦截。 */
function prepareAttachments(
  message: AgentMessage,
  images: NonNullable<AppendMessageInput['images']>,
  session: AgentSessionInfo,
) {
  const refs = new Set(
    message.parts
      .filter((part) => part.type === MessagePartType.IMAGE)
      .map((part) => part.attachmentId),
  )
  const kind =
    message.role === 'user' ? 'user_attachment' : message.role === 'tool' ? 'tool_image' : null
  const ids = new Set<string>()
  const pending = images.map((image) => {
    const tool = 'recordKind' in image && image.recordKind === 'tool_image'
    if (ids.has(image.id) || !(tool ? isAgentToolImage(image) : isAttachment(image)))
      throw new Error('INVALID_AGENT_ATTACHMENT')
    if (image.userId !== session.userId || image.projectId !== session.projectId)
      throw new Error('INVALID_AGENT_ATTACHMENT_OWNER')
    if (!refs.has(image.id) || kind !== (tool ? 'tool_image' : 'user_attachment'))
      throw new Error('UNREFERENCED_AGENT_ATTACHMENT')
    ids.add(image.id)
    // 用户原图已在工程文件系统，观察图的 Blob 则跟随本条工具消息提交。
    if (tool) {
      if (image.observation !== undefined && !isVisualObservation(image.observation))
        throw new Error('INVALID_VISUAL_OBSERVATION')
      return { ...snapshot({ ...image, blob: undefined }), blob: image.blob }
    }
    const { id, userId, projectId, original, conversionParams } = image as AgentAttachment
    return {
      ...snapshot({
        id,
        userId,
        projectId,
        original,
        conversionParams,
        encodedBytes: 'blob' in image && image.blob instanceof Blob ? image.blob.size : undefined,
      }),
      recordKind: 'user_attachment' as const,
    }
  })
  if (refs.size !== ids.size) throw new Error('MISSING_AGENT_ATTACHMENT')
  return pending
}

/** 索引返回顺序与对话顺序无关。沿当前叶节点回溯，遇到断链或循环时拒绝拼接错误上下文。 */
function messagePath(rows: AgentMessageRecord[], leafId: string | null): AgentMessage[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const path: AgentMessage[] = []
  while (leafId !== null) {
    const row = byId.get(leafId)
    if (!row) throw new Error('INVALID_AGENT_MESSAGE_PATH')
    byId.delete(leafId)
    const { parentId, sessionKey: _sessionKey, ...message } = row
    path.push(message)
    leafId = parentId
  }
  return path.reverse()
}

/** 消息只追加，只有会话元数据和附件上传缓存可以更新。 */
export class AgentSessionStore {
  private queue: Promise<void> = Promise.resolve()

  /** 账户与工程组成会话分区；同一工程的会话跨工具契约变更继续沿用。 */
  owner(userId: string, projectId: string) {
    return JSON.stringify([userId, projectId])
  }

  /** 先固定新消息及其父节点，排队后仅核对会话头，绝不读取或改写父消息。 */
  async append(input: AppendMessageInput, signal?: AbortSignal): Promise<void> {
    const { id, userId, projectId, createdAt, updatedAt } = input.session
    const { parentId, isCurrent = () => true } = input
    const message = snapshot(input.message)
    if (!message.id || message.modelCallStatus === 'running')
      throw new Error('INVALID_AGENT_MESSAGE')
    const pending = prepareAttachments(message, input.images ?? [], input.session)
    const owner = this.owner(userId, projectId)
    const key = JSON.stringify([owner, id])

    return this.enqueue(async () => {
      const db = await indexedDBService.openDB()
      signal?.throwIfAborted()
      if (!isCurrent()) throw new Error('TOOL_CONTEXT_EXPIRED')
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(
          ['agentSessions', 'agentMessages', 'agentAttachments'],
          'readwrite',
        )
        let failure: unknown
        const abort = (reason: unknown) => {
          failure = reason
          tx.abort()
        }
        const cancel = () => abort(signal?.reason)
        const cleanup = () => signal?.removeEventListener('abort', cancel)
        signal?.addEventListener('abort', cancel, { once: true })
        tx.oncomplete = () => {
          cleanup()
          resolve()
        }
        tx.onabort = () => {
          cleanup()
          reject(failure ?? tx.error ?? new Error('AGENT_APPEND_ABORTED'))
        }
        const sessions = tx.objectStore('agentSessions')
        const previous = sessions.get(key)
        previous.onsuccess = () => {
          if (!isCurrent()) return abort(new Error('TOOL_CONTEXT_EXPIRED'))
          const saved = previous.result?.data as AgentSessionRecord | undefined
          // 其他页面已推进叶节点，或前一条后台写入失败时，不能把新消息接到错误的位置。
          if ((saved ? saved.leafId : null) !== parentId)
            return abort(new Error('AGENT_SESSION_CONFLICT'))
          const data: AgentSessionRecord = {
            id,
            userId,
            projectId,
            createdAt: saved?.createdAt ?? createdAt,
            updatedAt,
            leafId: message.id,
            preview: saved?.preview ?? sessionPreview(message),
          }
          try {
            tx.objectStore('agentMessages').add({ ...message, sessionKey: key, parentId })
            const attachments = tx.objectStore('agentAttachments')
            for (const image of pending) {
              attachments.add({
                ...image,
                owner,
                sessionKey: key,
                messageId: message.id,
                key: JSON.stringify([key, image.id]),
              })
            }
            sessions.put({ key, owner, sessionKey: key, data })
          } catch (error) {
            abort(error)
          }
        }
      })
    })
  }

  /** 工程打开时只取列表元数据，不加载消息和图片。 */
  async list(userId: string, projectId: string): Promise<AgentSessionRecord[]> {
    await this.queue
    const rows = await indexedDBService.transaction<{ data: AgentSessionRecord }[]>(
      'agentSessions',
      'readonly',
      (table) => table.index('owner').getAll(this.owner(userId, projectId)),
    )
    return rows.map((row) => row.data)
  }

  /** 首次选择会话时读取该会话的消息，使用同一事务内的最新叶节点还原当前路径。 */
  async loadMessages(session: SessionIdentity): Promise<AgentMessage[]> {
    await this.queue
    const db = await indexedDBService.openDB()
    const key = JSON.stringify([this.owner(session.userId, session.projectId), session.id])
    const { rows, leafId } = await new Promise<{
      rows: AgentMessageRecord[]
      leafId: string | null
    }>((resolve, reject) => {
      const tx = db.transaction(['agentSessions', 'agentMessages'], 'readonly')
      const head = tx.objectStore('agentSessions').get(key)
      const log = tx.objectStore('agentMessages').index('session').getAll(key)
      tx.oncomplete = () => {
        if (!head.result) return reject(new Error('AGENT_SESSION_NOT_FOUND'))
        resolve({ rows: log.result, leafId: head.result.data.leafId })
      }
      tx.onabort = () => reject(tx.error ?? new Error('AGENT_HISTORY_READ_FAILED'))
    })
    return messagePath(rows, leafId)
  }

  /** 删除整个会话的所有分支和附件，排在此前写入之后。 */
  delete(session: SessionIdentity): Promise<AgentAttachmentRecord[]> {
    const owner = this.owner(session.userId, session.projectId)
    const key = JSON.stringify([owner, session.id])
    return this.enqueue(async () => {
      const db = await indexedDBService.openDB()
      return new Promise<AgentAttachmentRecord[]>((resolve, reject) => {
        const removed: AgentAttachmentRecord[] = []
        const transaction = db.transaction(
          ['agentSessions', 'agentMessages', 'agentAttachments'],
          'readwrite',
        )
        transaction.oncomplete = () => resolve(removed)
        transaction.onerror = transaction.onabort = () =>
          reject(transaction.error ?? new Error('对话图片存储事务失败'))
        transaction.objectStore('agentSessions').delete(key)
        const messages = transaction.objectStore('agentMessages')
        const keys = messages.index('session').openKeyCursor(key)
        keys.onsuccess = () => {
          const cursor = keys.result
          if (!cursor) return
          messages.delete(cursor.primaryKey)
          cursor.continue()
        }
        const request = transaction.objectStore('agentAttachments').index('session').openCursor(key)
        request.onsuccess = () => {
          const cursor = request.result
          if (cursor) {
            const record = cursor.value as AgentAttachmentRecord
            if (
              record.owner === owner &&
              record.sessionKey === key &&
              record.userId === session.userId &&
              record.projectId === session.projectId &&
              record.key === cursor.primaryKey &&
              record.key === JSON.stringify([key, record.id])
            ) {
              if (isRecord(record)) removed.push(record)
              cursor.delete()
            }
            cursor.continue()
          }
        }
      })
    })
  }

  /** 读取当前会话的图片；素材导入等入口可额外要求用户消息明确引用该原图。 */
  async readImage(
    session: SessionIdentity,
    id: string,
    options: { requireUserReference?: boolean; requireToolReference?: boolean } = {},
  ): Promise<AgentAttachmentRecord | undefined> {
    await this.queue
    const db = await indexedDBService.openDB()
    const owner = this.owner(session.userId, session.projectId)
    const sessionKey = JSON.stringify([owner, session.id])
    const role = options.requireToolReference
      ? 'tool'
      : options.requireUserReference
        ? 'user'
        : null
    return new Promise((resolve, reject) => {
      const tx = db.transaction(
        role ? ['agentAttachments', 'agentMessages', 'agentSessions'] : ['agentAttachments'],
        'readonly',
      )
      const key = JSON.stringify([sessionKey, id])
      const request = tx.objectStore('agentAttachments').get(key)
      let found: AgentAttachmentRecord | undefined
      request.onsuccess = () => {
        const image = request.result as AgentAttachmentRecord | undefined
        if (
          !isRecord(image) ||
          image.key !== key ||
          image.owner !== owner ||
          image.sessionKey !== sessionKey ||
          image.userId !== session.userId ||
          image.projectId !== session.projectId ||
          image.id !== id ||
          !image.messageId
        )
          return
        if (!role) {
          found = image
          return
        }
        if (image.recordKind !== (role === 'tool' ? 'tool_image' : 'user_attachment')) return
        // 只核实创建这张图片的已提交消息，不遍历历史图链。
        const head = tx.objectStore('agentSessions').get(sessionKey)
        const source = tx.objectStore('agentMessages').get([sessionKey, image.messageId])
        source.onsuccess = () => {
          const message = source.result as AgentMessageRecord | undefined
          if (
            head.result?.data?.id === session.id &&
            head.result.owner === owner &&
            head.result.data.userId === session.userId &&
            head.result.data.projectId === session.projectId &&
            message?.role === role &&
            (role !== 'tool' ||
              (!!message.toolCallId &&
                (message.toolSuccess === true ||
                  (message.toolName === 'run_js' && message.toolSuccess === false)))) &&
            message.parts.some(
              (part) => part.type === MessagePartType.IMAGE && part.attachmentId === id,
            )
          )
            found = image
        }
      }
      tx.oncomplete = () => resolve(found)
      tx.onabort = () => reject(tx.error ?? new Error('AGENT_IMAGE_READ_FAILED'))
    })
  }

  /** 只更新仍属于当前调用的上传缓存，不改变已经保存的图片内容。 */
  updateImageUpload(
    image: AgentAttachmentRecord,
    providerId: string,
    upload: ProviderUpload | undefined,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    return this.enqueue(async () => {
      if (!isCurrent()) return false
      const db = await indexedDBService.openDB()
      if (!isCurrent()) return false
      return new Promise<boolean>((resolve, reject) => {
        let updated = false
        const transaction = db.transaction('agentAttachments', 'readwrite')
        const store = transaction.objectStore('agentAttachments')
        const request = store.get(image.key)
        request.onsuccess = () => {
          const existing = request.result as AgentAttachmentRecord | undefined
          if (
            isCurrent() &&
            isRecord(existing) &&
            existing.recordKind === image.recordKind &&
            existing.owner === image.owner &&
            existing.sessionKey === image.sessionKey &&
            existing.messageId === image.messageId &&
            existing.id === image.id &&
            existing.userId === image.userId &&
            existing.projectId === image.projectId
          ) {
            const providerUploads = {
              ...existing.providerUploads,
              ...(upload ? { [providerId]: upload } : {}),
            }
            if (!upload) delete providerUploads[providerId]
            store.put({ ...existing, providerUploads })
            updated = true
          }
        }
        transaction.oncomplete = () => resolve(updated)
        transaction.onerror = transaction.onabort = () => reject(transaction.error)
      })
    })
  }

  /** 仅列出需要文件系统清理的用户原图；工具观察图随会话在数据库中删除。 */
  async listProjectAttachments(projectId: string): Promise<AgentUserAttachmentRecord[]> {
    await this.queue
    const db = await indexedDBService.openDB()
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('agentAttachments', 'readonly')
      const request = transaction.objectStore('agentAttachments').getAll()
      transaction.oncomplete = () =>
        resolve(
          (request.result as AgentAttachmentRecord[]).filter(
            (item): item is AgentUserAttachmentRecord =>
              item.recordKind === 'user_attachment' &&
              isAttachment(item) &&
              item.projectId === projectId,
          ),
        )
      transaction.onerror = transaction.onabort = () => reject(transaction.error)
    })
  }

  /** 串行执行存储操作；单次失败仍向调用者报告，后续已授权保存可以继续排队。 */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(operation)
    this.queue = pending.then(
      () => {},
      () => {},
    )
    return pending
  }
}

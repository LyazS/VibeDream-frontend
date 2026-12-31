import { computed, readonly, ref } from 'vue'
import { AgentSessionStore } from '../runtime/AgentSessionStore'
import {
  getAgentContextUsage,
  summarizeAgentCalls,
  summarizeAgentUsage,
  type AgentUsageRecord,
} from '../runtime/AgentUsage'
import {
  deleteAgentImageSource,
  forgetAgentImages,
  invalidateAgentImageUploads,
  prepareAgentImages,
  readSessionImage,
  rememberAgentImages,
} from '../services/agentImageService'
import type { AgentProviderSnapshot } from '../services/agentProviderService'
import type { ToolExecutionContext, ToolResult } from '../runtime/toolTypes'
import type { AssistantMessage } from '../transport/AgentClient'
import {
  AgentMessageRole,
  MessagePartType,
  createAgentSession,
  getMessageText,
  sessionPreview,
  type AgentImage,
  type AgentMessage,
  type AgentModelCall,
  type AgentSession,
  type AgentSessionRecord,
  type AgentToolImage,
  type BackgroundContextPart,
  type PendingToolStatus,
  type ToolCallPart,
} from '../types'
import { userMessage, type AgentInput } from './agentInput'
import {
  displayMessage,
  pendingQuestion,
  pendingTools,
  toolResultMessage,
  summarizeCall,
  textMessage,
  toolCalls,
} from './messages'
import { selectImages, type ModelEntry } from '../providers/opencode/budget'
import { buildModelHistory, inputRuntime, scriptResult } from './modelHistory'

export type AgentSessions = ReturnType<typeof createAgentSessions>

/** 整批工具共用发起调用时的会话和取消信号，执行器只需交回本次结果和观察图。 */
export interface AgentToolBatch {
  modelCallId: string
  calls: ToolCallPart[]
  pending: Map<string, PendingToolStatus>
  commitResult: (
    part: ToolCallPart,
    result: ToolResult,
    images?: AgentToolImage[],
  ) => Promise<boolean>
}

type ToolSubmission = {
  call: AgentModelCall
  part: ToolCallPart
  result: ToolResult
  images: AgentToolImage[]
  context: Pick<ToolExecutionContext, 'signal' | 'isCurrent'>
}

type Owner = Pick<AgentSession, 'userId' | 'projectId'>

function blankSession(owner: Owner) {
  const now = new Date().toISOString()
  return createAgentSession({
    ...owner,
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
  })
}

/** 一个账户与工程组合对应一组内存会话。历史加载期间也有可供界面读取的空白会话。 */
function newPartition(owner: Owner) {
  const current = blankSession(owner)
  // 未打开的历史只有元数据。首次选择后用内存会话替换，切换回来可直接复用。
  const sessions = new Map<string, AgentSession | AgentSessionRecord>([[current.id, current]])
  return { current, sessions, selection: 0 }
}

/** 管理当前账户和工程下的会话。异步任务持有启动时的会话对象，界面始终读取 current。 */
export function createAgentSessions(
  owner: () => Owner,
  captureContext: () => BackgroundContextPart,
) {
  const sessionStore = new AgentSessionStore()
  const partition = ref(newPartition(owner()))
  const current = computed(() => partition.value.current)
  const historyLoading = ref(false)
  const storageError = ref<string | null>(null)
  const pendingInteraction = computed(() => pendingQuestion(current.value))

  /** 重载后同一会话 ID 可能指向新对象。核对对象引用才能拦住旧任务的迟到回调。 */
  function owns(session: AgentSession) {
    const { userId, projectId } = owner()
    return (
      session.userId === userId &&
      session.projectId === projectId &&
      partition.value.sessions.get(session.id) === session
    )
  }

  // 历史读取或运行中保存失败会阻止继续发送。首次输入保存失败由提交入口单独回滚。
  function onStorageError(session: AgentSession, error: unknown) {
    // 前一条写入失败可能引发后续的父节点冲突，保留最先发生的错误。
    if (owns(session)) storageError.value ??= error instanceof Error ? error.message : String(error)
  }

  /**
   * 会话消息的唯一写入口。输入和助手回复可以先展示，工具结果与观察图必须在同一事务成功后才展示。
   * 写入失败时，普通输入可以撤回重试，已执行的操作则要阻止继续运行，避免覆盖未保存的结果。
   */
  async function commitMessage(
    session: AgentSession,
    entry: { message: AgentMessage; images?: readonly AgentImage[] } | ToolSubmission,
  ): Promise<boolean> {
    const tool = 'result' in entry ? entry : undefined
    if (
      tool &&
      (!tool.context.isCurrent() ||
        session.latestModelCall !== tool.call ||
        !tool.call.pendingTools?.has(tool.part.tool_call_id))
    )
      return false
    const message = 'message' in entry ? entry.message : toolResultMessage(entry.part, entry.result)
    const { id, userId, projectId, createdAt, updatedAt: previousUpdatedAt } = session
    // 写入前固定父节点。即使上次中断时的部分回复仍在后台提交，也只能接在它后面。
    const parentId = session.messages.at(-1)?.id ?? null
    const updatedAt = new Date().toISOString()
    function publish() {
      session.messages.push(message)
      session.updatedAt = updatedAt
    }
    if (!tool) publish()
    try {
      await sessionStore.append(
        {
          session: { id, userId, projectId, createdAt, updatedAt },
          parentId,
          message,
          images: entry.images,
          isCurrent: tool?.context.isCurrent,
        },
        tool?.context.signal,
      )
      if (!tool) return true
      if (!tool.context.isCurrent()) return false
      publish()
      tool.call.pendingTools?.delete(tool.part.tool_call_id)
      return tool.result.success
    } catch (error) {
      if (tool && !tool.context.isCurrent()) return false
      const conflict = error instanceof Error && error.message === 'AGENT_SESSION_CONFLICT'
      if (tool?.images.length && !conflict) {
        // 只重试一次。脚本已有失败结果时保留原始原因、环境状态和已交付的文本。
        const diagnostic = 'tool_image_save_failed：工具图片保存失败，本次观察未提交。'
        const script = message.toolName === 'run_js' ? scriptResult(message) : undefined
        const output = script?.failure
          ? JSON.stringify({
              ...script,
              shown: script.shown.map((item) =>
                item.type === 'image' ? { type: 'text', text: diagnostic + '\n' } : item,
              ),
            })
          : diagnostic
        return commitMessage(session, { ...tool, result: { success: false, output }, images: [] })
      }
      if (message.role === AgentMessageRole.USER && session.messages.at(-1)?.id === message.id) {
        session.messages.pop()
        session.updatedAt = previousUpdatedAt
      }
      if (conflict || message.role !== AgentMessageRole.USER) onStorageError(session, error)
      throw error
    }
  }

  /** 输入和回答都要等本地提交完成后再请求模型。只有普通输入需要采集工程上下文。 */
  async function commitInput(
    session: AgentSession,
    input: AgentInput,
    ptc: { captureInput: () => AgentMessage['jsRuntime'] },
  ) {
    const runtime = inputRuntime(session.messages, ptc.captureInput())
    if (input.kind === 'answer') {
      const message = textMessage('tool', input.text)
      if (runtime === 'reset') message.jsRuntime = runtime
      message.toolCallId = input.toolCallId
      message.toolName = 'ask_user'
      message.toolSuccess = true
      message.submittedVia = input.via
      session.latestModelCall?.pendingTools?.delete(input.toolCallId)
      await commitMessage(session, { message })
      return
    }
    const message = userMessage(input, input.kind === 'queued' ? input.context : captureContext())
    if (runtime) message.jsRuntime = runtime
    await commitMessage(session, { message, images: input.images })
    if (input.images.length && owns(session))
      rememberAgentImages(sessionStore, session, input.images)
  }

  /** 正常回复统一等本地写入成功，再交给循环执行工具、消费队列或结束运行。 */
  async function completeCall(
    session: AgentSession,
    call: AgentModelCall,
    message: AssistantMessage,
    context: ToolSubmission['context'],
  ): Promise<AgentToolBatch | 'final'> {
    const { assistant } = call
    assistant.reasoning_content = message.reasoning_content
    assistant.parts = [
      { type: MessagePartType.TEXT, text: message.content },
      ...(message.tool_calls ?? []).map((tool) => ({
        type: MessagePartType.TOOL_CALL as const,
        tool_call_id: tool.id,
        tool_name: tool.name,
        args: tool.args,
      })),
    ]
    assistant.modelCallStatus = 'completed'
    const calls = toolCalls(assistant)
    // 先登记工具状态，确保写入期间停止时也能清理。写入失败由外层统一恢复未提交的输入。
    if (calls.length) {
      call.pendingTools = new Map(calls.map((part) => [part.tool_call_id, 'queued' as const]))
    }
    await commitMessage(session, { message: assistant })
    if (!call.pendingTools) return 'final'
    return {
      modelCallId: call.id,
      calls,
      pending: call.pendingTools,
      commitResult: (part, result, images = []) =>
        commitMessage(session, { call, part, result, images, context }),
    }
  }

  /** 完整回复已由 completeCall 负责写入，停止时不能重复提交。生成中断才保存已有内容或失败原因。 */
  function interruptCall(
    session: AgentSession,
    call: AgentModelCall,
    reason: 'cancelled' | 'failed',
    error?: unknown,
  ) {
    call.pendingTools?.clear()
    const { assistant } = call
    if (assistant.modelCallStatus !== 'running') return
    assistant.modelCallStatus = reason
    if (reason === 'failed') {
      assistant.modelCallError = error instanceof Error ? error.message : String(error)
      if (error instanceof Error && 'code' in error && typeof error.code === 'string')
        assistant.modelCallErrorCode = error.code
    } else if (!assistant.reasoning_content?.trim() && !getMessageText(assistant).trim()) {
      return
    }
    // 中断时立即释放运行权，部分回复在后台写入，存储错误由 commitMessage 记录。
    void commitMessage(session, { message: assistant }).catch(() => {})
  }

  /** 模型历史使用发送时的工程快照和已保存的图片，不包含正在生成的回复。 */
  async function modelHistory(
    session: AgentSession,
    provider: AgentProviderSnapshot,
    signal: AbortSignal,
    isCurrent: () => boolean,
    call: AgentModelCall,
    entry: ModelEntry,
  ) {
    const selection =
      provider.opencode && provider.image_upload
        ? await selectImages(
            session,
            sessionStore,
            signal,
            provider.opencode,
            provider.image_upload,
            entry,
          )
        : undefined
    if (selection) call.omittedImages = selection.omitted
    const messages = selection?.messages ?? session.messages
    const images = await prepareAgentImages(
      session,
      sessionStore,
      { provider, projectId: session.projectId },
      signal,
      isCurrent,
      messages,
    )
    for (const id of selection?.protectedIds ?? []) {
      const image = images.get(id)
      if (!image || image.kind === 'unavailable' || image.source === 'missing')
        throw Object.assign(new Error('AGENT_IMAGE_REQUIRED'), { code: 'AGENT_IMAGE_REQUIRED' })
    }
    return isCurrent() ? buildModelHistory(messages, images, entry.memory) : []
  }

  function invalidateImageUploads(
    session: AgentSession,
    providerId: string,
    signal: AbortSignal,
    isCurrent: () => boolean,
    references?: ReadonlySet<string>,
  ) {
    const pending = invalidateAgentImageUploads(
      session,
      sessionStore,
      providerId,
      signal,
      isCurrent,
      references,
    )
    if (references) return pending
    return pending.catch((error) => {
      if (!signal.aborted) onStorageError(session, error)
    })
  }

  function getImage(id: string, savingImages?: readonly AgentImage[]) {
    return readSessionImage(sessionStore, current.value, id, savingImages)
  }

  /** 费用结算可能晚于停止或切换会话，用发起请求时登记的调用 ID 找回原会话。 */
  function onSettlement(modelCallId: string, record: AgentUsageRecord) {
    for (const session of partition.value.sessions.values()) {
      if (
        'messages' in session &&
        Object.hasOwn(session.usageRecords, modelCallId) &&
        owns(session)
      ) {
        session.usageRecords[modelCallId] = record
        return
      }
    }
  }

  /** 整体替换内存分区，使旧会话和未完成的历史读取同时失效。 */
  function reset() {
    partition.value = newPartition(owner())
    forgetAgentImages(sessionStore)
    historyLoading.value = false
    storageError.value = null
  }

  /** 历史只加入可选列表，保留当前选择，避免重载时自动续跑工具或模型。 */
  async function load() {
    // 即使又切回同一个账户，旧分区尚未完成的读取也不能覆盖新分区。
    const target = partition.value
    const { userId, projectId } = target.current
    historyLoading.value = true
    try {
      const saved = await sessionStore.list(userId, projectId)
      if (target !== partition.value) return
      for (const session of saved) target.sessions.set(session.id, session)
    } catch (error) {
      if (target === partition.value) onStorageError(target.current, error)
    } finally {
      if (target === partition.value) historyLoading.value = false
    }
  }

  /** 空白会话先留在内存，首次提交输入时才写入存储。 */
  function newChat() {
    partition.value.selection++
    const session = blankSession(owner())
    partition.value.sessions.set(session.id, session)
    partition.value.current = session
  }

  /** 读取历史不占用工程执行权。后点的会话、新对话、删除和切换账户都会使旧请求失效。 */
  async function selectSession(id: string) {
    const target = partition.value
    const selection = ++target.selection
    const entry = target.sessions.get(id)
    if (!entry) return false
    if ('messages' in entry) {
      target.current = entry
      return true
    }
    const valid = () =>
      target === partition.value &&
      selection === target.selection &&
      target.sessions.get(id) === entry
    try {
      const messages = await sessionStore.loadMessages(entry)
      if (!valid()) return false
      const session = createAgentSession(entry, messages)
      target.sessions.set(id, session)
      target.current = session
      return true
    } catch (error) {
      if (!valid()) return false
      throw error
    }
  }

  /** 先解除内存中的会话归属，再按存储队列顺序删除历史，最后清理用户原图文件。 */
  async function deleteSession(
    id: string,
    activeId: string | null,
    discard: (session: AgentSession) => void,
  ) {
    const session = partition.value.sessions.get(id)
    if (!session || id === activeId) return false
    partition.value.sessions.delete(id)
    if (current.value === session) newChat()
    if ('messages' in session) {
      discard(session)
      forgetAgentImages(sessionStore, session)
    }
    const attachments = await sessionStore.delete(session)
    await Promise.all(
      attachments
        .filter((image) => image.recordKind === 'user_attachment')
        .map((image) => deleteAgentImageSource(image)),
    )
    return true
  }

  /** 列表只展示已有消息的会话。等待回答期间会话可标记为 waiting，同时让出工程执行权。 */
  function history(activeId: string | null) {
    return [...partition.value.sessions.values()]
      .filter((entry) => ('messages' in entry ? entry.messages.length > 0 : entry.leafId !== null))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((entry) => ({
        id: entry.id,
        updatedAt: entry.updatedAt,
        preview: 'messages' in entry ? sessionPreview(entry.messages[0]) : entry.preview,
        running: activeId === entry.id,
        waiting: 'messages' in entry && Boolean(pendingQuestion(entry)),
      }))
  }

  const messages = computed(() => current.value.messages)
  // 首个增量到达时展示同一条响应式消息，后续增量只更新正文，结束时才加入历史。
  const streamingReply = computed(() => {
    const reply = current.value.latestModelCall?.assistant
    if (reply?.modelCallStatus !== 'running') return null
    return reply.reasoning_content || getMessageText(reply) ? reply : null
  })
  // 工具调用 ID 在同一个会话中唯一。卡片、工具状态和图片展示共用已提交的结果。
  const toolResults = computed(() => {
    const results: Record<string, AgentMessage> = Object.create(null)
    for (const message of messages.value) {
      if (message.role === 'tool' && message.toolCallId) results[message.toolCallId] = message
    }
    return results
  })
  const api = {
    currentSessionId: computed(() => current.value.id),
    currentMessages: readonly(
      computed(() => {
        const call = current.value.latestModelCall
        const visible = messages.value
          .filter((message) => message.role !== 'tool')
          .map((message) => displayMessage(message, toolResults.value, call?.pendingTools))
        if (streamingReply.value)
          visible.push(displayMessage(streamingReply.value, toolResults.value))
        return visible
      }),
    ),
    toolResults,
    callStats: computed(() => summarizeAgentCalls(messages.value)),
    latestModelCall: readonly(computed(() => summarizeCall(current.value.latestModelCall))),
    usage: readonly(computed(() => summarizeAgentUsage(current.value.usageRecords))),
    contextUsage: readonly(
      computed(() =>
        getAgentContextUsage(current.value.usageRecords, current.value.latestModelCall?.id),
      ),
    ),
    toolExecutions: readonly(computed(() => pendingTools(current.value))),
    pendingInteraction: readonly(pendingInteraction),
    historyLoading: readonly(historyLoading),
    storageError: readonly(storageError),
    newChat,
    selectSession,
  }
  return {
    current,
    api,
    owns,
    reset,
    load,
    captureContext,
    commitInput,
    completeCall,
    interruptCall,
    modelHistory,
    invalidateImageUploads,
    getImage,
    history,
    deleteSession,
    onSettlement,
  }
}

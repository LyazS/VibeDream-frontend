import { computed, shallowReactive, shallowRef, type ComputedRef } from 'vue'
import { createToolRuntime } from '../runtime/ToolRuntime'
import type { AgentProviderSnapshot } from '../services/agentProviderService'
import { createAgentDrafts } from '../session/agentDrafts'
import { prepareMessage, type AgentInput } from '../session/agentInput'
import type { AgentSessions } from '../session/agentSessions'
import type { AgentClient } from '../transport/AgentClient'
import type { AgentImage, AgentModelCall, AgentSession, InteractionSubmittedVia } from '../types'
import { runLoop, type LoopServices } from './agentLoop'

interface RunnerOptions {
  client: AgentClient
  sessions: AgentSessions
  ready: ComputedRef<boolean>
}

/** 一轮运行只保留自己的状态。首次保存结束后释放输入，后续模型请求直接读取会话历史。 */
export interface AgentRun {
  session: AgentSession
  controller: AbortController
  saving: AgentInput | null
  /** 等待连接时可能停止，只有本轮实际创建的调用才需要收尾。 */
  call?: AgentModelCall
  provider?: AgentProviderSnapshot
}

/** 每个工程只有一轮活动运行。切换会话只改变界面归属，不会释放执行权。 */
export function createAgentRunner({ client, sessions, ready }: RunnerOptions) {
  const { current } = sessions
  const active = shallowRef<AgentRun | null>(null)
  const activeSessionId = computed(() => active.value?.session.id ?? null)
  const busy = computed(() => active.value !== null)
  const running = computed(() => active.value?.session === current.value)
  const draftSubmitting = computed(() => running.value && active.value?.saving?.kind === 'draft')
  const canStart = computed(() => ready.value && !busy.value)
  const canSend = computed(() => canStart.value && !sessions.api.pendingInteraction.value)
  const drafts = createAgentDrafts({
    current,
    canSend,
    draftSubmitting,
    canEdit: computed(() => ready.value && (!busy.value || running.value)),
  })

  // 客户端、工具和会话在各轮之间共享。异步操作必须带回发起它的运行，不能误停下一轮。
  const services: LoopServices = {
    client,
    sessions,
    tools: createToolRuntime(),
    isCurrent,
    cancel,
  }

  function isCurrent(run: AgentRun) {
    return (
      active.value === run &&
      !run.controller.signal.aborted &&
      ready.value &&
      sessions.owns(run.session)
    )
  }

  function cancel(run: AgentRun) {
    if (active.value !== run) return
    run.controller.abort()
    // 停止模型可以立即释放执行权。首次保存不可撤销，必须等事务完成再交接草稿。
    if (!run.saving) finish(run, 'cancelled')
  }

  function finish(run: AgentRun, reason: 'completed' | 'cancelled' | 'failed', error?: unknown) {
    if (active.value !== run) return
    if (run.call && reason !== 'completed')
      sessions.interruptCall(run.session, run.call, reason, error)
    active.value = null
  }

  /** 已提交的输入始终返回成功，模型和工具异常只结束本轮，不会被输入框误报为保存失败。 */
  async function execute(run: AgentRun) {
    run.saving = null
    try {
      if (isCurrent(run)) await runLoop(run, services)
      finish(run, isCurrent(run) ? 'completed' : 'cancelled')
    } catch (error) {
      finish(run, 'failed', error)
    }
    return true
  }

  /** 只接收已校验的输入，先同步占用工程。旧账户的写入结果不得影响新账户。 */
  async function startRun(input: AgentInput | null) {
    if (!input) return false
    const session = current.value
    const run: AgentRun = shallowReactive({
      session,
      controller: new AbortController(),
      saving: input,
    })
    active.value = run
    try {
      const write = sessions.commitInput(session, input)
      if (input.kind !== 'answer' && input.images.length) drafts.protectImages(input.images, write)
      await write
    } catch (error) {
      if (active.value !== run) return false
      active.value = null
      if (input.kind === 'draft') throw error
      return false
    }
    if (active.value !== run) return true
    if (input.kind === 'draft') drafts.discard(session)
    return execute(run)
  }

  function send(text: string, images: readonly AgentImage[] = []) {
    return startRun(canSend.value ? prepareMessage(current.value, 'direct', text, images) : null)
  }

  function sendDraft() {
    return startRun(drafts.preparedInput.value)
  }

  async function answerQuestion(answer: string, via: InteractionSubmittedVia = 'custom_input') {
    const text = answer.trim()
    const question = sessions.api.pendingInteraction.value
    if (!canStart.value || !text || !question) return false
    return startRun({ kind: 'answer', toolCallId: question.interaction_id, text, via })
  }

  function getImage(id: string) {
    const input = running.value ? active.value?.saving : null
    return sessions.getImage(id, input?.kind === 'answer' ? undefined : input?.images)
  }

  function stop() {
    if (running.value && active.value) cancel(active.value)
  }

  function reset() {
    const run = active.value
    drafts.reset()
    if (run) cancel(run)
    active.value = null
  }

  return {
    reset,
    discardDraft: drafts.discard,
    api: {
      ...drafts.api,
      draftSubmitting,
      running,
      busy,
      activeSessionId,
      send,
      sendDraft,
      answerQuestion,
      getImage,
      stop,
    },
  }
}

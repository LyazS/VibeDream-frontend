import { computed, readonly, shallowReactive, shallowRef, type ComputedRef } from 'vue'
import { createPtcEntry, isPtcEnabled } from '../ptc/entry'
import { agentTools, createToolRuntime } from '../runtime/ToolRuntime'
import type { AgentProviderSnapshot } from '../services/agentProviderService'
import { createAgentDrafts } from '../session/agentDrafts'
import {
  prepareMessage,
  type AgentInput,
  type MessageInput,
  type QueuedInput,
  type QueueMode,
} from '../session/agentInput'
import type { AgentSessions } from '../session/agentSessions'
import type { AgentClient } from '../transport/AgentClient'
import type { AgentImage, AgentModelCall, AgentSession, InteractionSubmittedVia } from '../types'
import { runLoop, type LoopServices } from './agentLoop'

interface RunnerOptions {
  client: AgentClient
  sessions: AgentSessions
  ready: ComputedRef<boolean>
}

/** 两个队列独立入队，各自按发送顺序消费。 */
type MessageQueues = Record<QueueMode, QueuedInput[]>

function drainQueues({ steer, followUp }: MessageQueues) {
  const pending = [...steer, ...followUp]
  steer.length = 0
  followUp.length = 0
  return pending
}

/** 一轮运行只保留自己的状态。首次保存结束后释放输入，后续模型请求直接读取会话历史。 */
export interface AgentRun {
  tools:
    | ReturnType<typeof createPtcEntry>
    | (ReturnType<typeof createToolRuntime> & {
        kind: 'legacy'
        definitions: typeof agentTools
        prompt?: undefined
      })
  queues: MessageQueues
  accepting: boolean
  scriptRunning?: boolean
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
  const canQueue = computed(() => {
    const run = active.value
    return (
      !!run &&
      running.value &&
      run.tools.kind === 'ptc' &&
      run.accepting &&
      isCurrent(run) &&
      !sessions.api.pendingInteraction.value
    )
  })
  const drafts = createAgentDrafts({
    current,
    canSend: computed(() => canSend.value || canQueue.value),
    draftSubmitting,
    // 存储冲突仍会阻止继续写入，允许用户编辑和复制已打开会话里恢复的草稿。
    canEdit: computed(
      () =>
        (ready.value || (!!sessions.api.storageError.value && current.value.messages.length > 0)) &&
        (!busy.value || running.value),
    ),
  })

  // 会话对象隔离重载和账户切换。ask_user 释放运行权后，追加消息仍等待原会话继续。
  const sessionQueues = new WeakMap<AgentSession, MessageQueues>()
  function queuesFor(session: AgentSession) {
    let queues = sessionQueues.get(session)
    if (!queues) {
      queues = {
        steer: shallowReactive<QueuedInput[]>([]),
        followUp: shallowReactive<QueuedInput[]>([]),
      }
      sessionQueues.set(session, queues)
    }
    return queues
  }
  // 只合并展示仍可撤回的消息。写入中的消息由 run.saving 持有。
  const queuedMessages = computed(() => {
    const { steer, followUp } = queuesFor(current.value)
    return [...steer, ...followUp]
  })
  const mode = shallowRef<QueueMode>('steer')
  const queueMode = computed(() => (isPtcEnabled() ? mode.value : null))
  function toggleQueueMode() {
    mode.value = mode.value === 'steer' ? 'followUp' : 'steer'
  }

  function enqueue(input: MessageInput) {
    const item: QueuedInput = {
      kind: 'queued',
      mode: mode.value,
      id: crypto.randomUUID(),
      text: input.text,
      images: input.images,
      context: sessions.captureContext(),
      createdAt: new Date().toISOString(),
    }
    queuesFor(current.value)[item.mode].push(item)
    drafts.detach()
    return true
  }

  /** 手动撤回按位置删除。已经出队的消息在两个队列中都找不到。 */
  function withdrawQueued(id: string) {
    const { steer, followUp } = queuesFor(current.value)
    for (const queue of [steer, followUp]) {
      const index = queue.findIndex((item) => item.id === id)
      if (index < 0) continue
      const item = queue[index]!
      queue.splice(index, 1)
      drafts.releaseImages(item.images)
      return true
    }
    return false
  }

  // 只跨轮保留 PTC 入口。用会话对象区分同 ID 的重载历史，每轮独立创建模型请求和取消信号。
  const environments = shallowReactive(new Map<AgentSession, ReturnType<typeof createPtcEntry>>())
  // 统计面板跟随正在查看的会话，只读取存活的环境，不消费重置提示。
  const jsMemory = computed(() => environments.get(current.value)?.memory)
  let legacy: ReturnType<typeof createToolRuntime> | undefined
  function releaseEnvironment(session: AgentSession) {
    environments.get(session)?.dispose()
    environments.delete(session)
  }

  function toolsForRun(session: AgentSession) {
    if (isPtcEnabled()) {
      const entry = environments.get(session)
      if (entry) return entry
      const tools = createPtcEntry()
      environments.set(session, tools)
      return tools
    }
    releaseEnvironment(session)
    legacy ??= createToolRuntime()
    return { ...legacy, kind: 'legacy' as const, definitions: agentTools }
  }
  const services: LoopServices = {
    client,
    sessions,
    isCurrent,
    commitQueued,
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
    run.accepting = false
    // 用户停止正在执行的脚本时保留会话写入权，直到已提交的修改完成结算。
    if (run.tools.kind === 'ptc' && run.scriptRunning) {
      run.tools.stop()
      return
    }
    run.controller.abort()
    // 停止模型可以立即释放执行权。输入保存不可撤销，必须等事务完成再交接附件。
    if (!run.saving) finish(run, 'cancelled')
  }

  function finish(run: AgentRun, reason: 'completed' | 'cancelled' | 'failed', error?: unknown) {
    if (active.value !== run) return
    if (run.tools.kind === 'ptc' && (run.tools.stopped || sessions.api.storageError.value))
      releaseEnvironment(run.session)
    if (reason !== 'completed') {
      // 批次中未提交的消息已放回原队首。将所有未提交的输入一次性交还原会话。
      if (sessions.owns(run.session)) drafts.restore(run.session, drainQueues(run.queues))
      if (run.call) sessions.interruptCall(run.session, run.call, reason, error)
    }
    active.value = null
  }

  /** 已提交的输入始终返回成功，模型和工具异常只结束本轮，不会被输入框误报为保存失败。 */
  async function execute(run: AgentRun) {
    try {
      if (isCurrent(run)) await runLoop(run, services)
      finish(run, isCurrent(run) ? 'completed' : 'cancelled')
    } catch (error) {
      finish(run, 'failed', error)
    }
    return true
  }

  /** 每条消息单独提交。写入期间原图由草稿任务保护，成功后移交给历史。 */
  function saveInput(run: AgentRun, input: AgentInput) {
    const write = sessions.commitInput(
      run.session,
      input,
      run.tools.kind === 'ptc' ? run.tools : undefined,
    )
    if (input.kind !== 'answer' && input.images.length) drafts.protectImages(input.images, write)
    return write
  }

  /** 一批只来自一个队列。按顺序写入，上一条保存成功后才能作为下一条的父消息。 */
  async function commitQueued(run: AgentRun, batch: readonly QueuedInput[]) {
    let saved = 0
    try {
      while (saved < batch.length && isCurrent(run)) {
        const input = batch[saved]!
        run.saving = input
        await saveInput(run, input)
        saved++
        if (active.value === run) drafts.releaseImages(input.images)
      }
    } finally {
      // 停止时等当前写入结算，不再开始下一条。失败时 saved 仍指向写入失败的消息。
      // 两种情况都把未保存的部分放在新到消息之前，交给 finish 恢复草稿，不自动重试。
      // 主动停止也会中止信号，所以这里只检查运行和会话归属，防止旧账号或工程重新入队。
      const firstUnsaved = batch[saved]
      if (firstUnsaved && active.value === run && sessions.owns(run.session)) {
        run.queues[firstUnsaved.mode].unshift(...batch.slice(saved))
      }
      run.saving = null
    }
  }

  /** 只接收已校验的输入，先同步占用工程。旧账户的写入结果不得影响新账户。 */
  async function startRun(input: AgentInput | null) {
    if (!input) return false
    const session = current.value
    const run: AgentRun = shallowReactive({
      session,
      tools: toolsForRun(session),
      controller: new AbortController(),
      saving: input,
      queues: queuesFor(session),
      accepting: false,
    })
    active.value = run
    try {
      await saveInput(run, input)
    } catch (error) {
      if (active.value !== run) return false
      finish(run, 'failed', error)
      if (input.kind === 'draft') throw error
      return false
    } finally {
      run.saving = null
    }
    if (active.value !== run) return true
    if (input.kind === 'draft') drafts.discard(run.session)
    return execute(run)
  }

  function send(text: string, images: readonly AgentImage[] = []) {
    return startRun(canSend.value ? prepareMessage(current.value, 'direct', text, images) : null)
  }

  async function sendDraft() {
    const input = drafts.preparedInput.value
    if (!input) return false
    if (canQueue.value) return enqueue(input)
    return startRun(input)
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

  function discardSession(session: AgentSession) {
    releaseEnvironment(session)
    const queues = sessionQueues.get(session)
    if (queues) {
      for (const item of drainQueues(queues)) drafts.releaseImages(item.images)
      sessionQueues.delete(session)
    }
    drafts.discard(session)
  }

  function reset() {
    const run = active.value
    for (const tools of environments.values()) tools.dispose()
    environments.clear()
    drafts.reset()
    if (run) {
      drainQueues(run.queues)
      run.controller.abort()
      finish(run, 'cancelled')
    }
    active.value = null
  }

  return {
    reset,
    discardSession,
    api: {
      ...drafts.api,
      jsMemory,
      queueMode,
      toggleQueueMode,
      queuedMessages: readonly(queuedMessages),
      withdrawQueued,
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

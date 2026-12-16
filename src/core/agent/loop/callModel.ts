import { AgentClientError } from '../transport/AgentClient'
import { buildTextMessages } from '../prompts/textMessages'
import { agentTools } from '../runtime/ToolRuntime'
import { getAgentProvider, imageUploaderId } from '../services/agentProviderService'
import { textMessage } from '../session/messages'
import { AgentMessageRole, MessagePartType, type AgentModelCall } from '../types'
import type { LoopServices } from './agentLoop'
import type { AgentRun } from './agentRun'

/** 一次请求依次准备供应商、历史图片和消息，再将流式回复写入同一条助手消息。 */
async function streamReply(run: AgentRun, services: LoopServices, call: AgentModelCall) {
  const { session, controller } = run
  const { signal } = controller
  const { sessions, client } = services
  const isCurrent = () => services.isCurrent(run)
  const { projectId } = session
  const { assistant } = call
  run.provider ??= await getAgentProvider(projectId, signal)
  if (!isCurrent()) return
  const provider = run.provider
  const history = await sessions.modelHistory(session, provider, signal, isCurrent, call)
  if (!isCurrent()) return
  const messages = buildTextMessages(history)
  // 占位用于识别迟到结算。实际用量统一由 AgentClient.onSettlement 提交。
  session.usageRecords[call.id] = { usage: null, chargedAmount: null }
  const stream = await client.stream(
    {
      modelCallId: call.id,
      ...(provider.id === 'opencode' ? { agentSessionId: session.id } : {}),
      provider,
      projectId,
      tools: agentTools,
      messages,
    },
    { signal },
  )
  if (!isCurrent()) return

  // 流式文本和思考直接更新界面，整条回复结束或显式停止时再保存。
  for await (const chunk of stream) {
    if (!isCurrent()) return
    if (chunk.type === 'reasoning.done' || !chunk.delta) continue
    if (chunk.type === 'reasoning.delta') {
      assistant.reasoning_content = (assistant.reasoning_content ?? '') + chunk.delta
    } else {
      const text = assistant.parts[0]
      if (text?.type === MessagePartType.TEXT) text.text += chunk.delta
    }
  }
  if (!isCurrent()) return
  const { message } = await stream.finalCompletion()
  if (!isCurrent()) return
  // 会话模块提交完整回复。只有可执行的工具批次才会返回给循环。
  return sessions.completeCall(session, call, message, { signal, isCurrent })
}

/** 每次请求使用新的调用 ID，并关联触发请求的用户消息或工具结果。 */
export async function callModel(run: AgentRun, services: LoopServices) {
  // 本地停止可立即发起新运行，旧请求仍需等服务端释放 WebSocket 调用槽。
  await services.client.waitForIdle()
  if (!services.isCurrent(run)) return
  const { session } = run
  session.latestModelCall = {
    id: crypto.randomUUID(),
    inputMessageId: session.messages.at(-1)!.id,
    assistant: { ...textMessage(AgentMessageRole.ASSISTANT, ''), modelCallStatus: 'running' },
  }
  run.call = session.latestModelCall
  try {
    return await streamReply(run, services, run.call)
  } catch (error) {
    if (
      services.isCurrent(run) &&
      run.provider?.image_upload?.id === 'lightcut' &&
      error instanceof AgentClientError &&
      error.code === 'AGENT_IMAGE_REFERENCE_INVALID' &&
      error.acceptance === 'not_accepted' &&
      error.invalidReferences?.length
    ) {
      const call = run.call
      const cleared = await services.sessions.invalidateImageUploads(
        session,
        run.provider.image_upload.id,
        () => services.isCurrent(run),
        new Set(error.invalidReferences),
      )
      if (!services.isCurrent(run)) return
      if (!cleared) throw error
      delete session.usageRecords[call.id]
      call.id = crypto.randomUUID()
      return streamReply(run, services, call)
    }
    if (
      services.isCurrent(run) &&
      run.provider &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'AGENT_IMAGE_URL_EXPIRED'
    ) {
      // 清除本会话在该供应商下的图片上传缓存。下次请求重新准备图片，本次请求不自动重试。
      await services.sessions.invalidateImageUploads(session, imageUploaderId(run.provider), () =>
        services.isCurrent(run),
      )
    }
    throw error
  }
}

import { createToolImageStaging } from '../runtime/ToolImageStaging'
import type { AgentToolBatch } from '../session/agentSessions'
import { copyToolCall } from '../session/messages'
import { registerToolBatchCancellation } from '../tools/cancellation'
import type { ToolResult } from '../tools/types'
import type { AgentToolImage, ToolCallPart } from '../types'
import type { LoopServices } from './agentLoop'
import type { AgentRun } from './agentRun'

function failure(error: unknown): ToolResult {
  return { success: false, output: error instanceof Error ? error.message : String(error) }
}

/** 依次执行会话已提交的工具批次。队列只在本次调用中存在。 */
export async function executeToolBatch(
  run: AgentRun,
  services: LoopServices,
  batch: AgentToolBatch,
) {
  const { session, controller } = run
  const { userId, projectId } = session
  const { signal } = controller
  const { tools } = run
  const { modelCallId, calls, pending, commitResult } = batch
  const isCurrent = () => services.isCurrent(run)
  const context = { userId, projectId, signal, isCurrent }

  async function executeOne(part: ToolCallPart) {
    const { tool_call_id: id, tool_name: name } = part
    run.scriptRunning = tools.kind === 'ptc' && name === 'run_js'
    pending.set(id, 'running')
    const staging = createToolImageStaging(context, name)
    const release = registerToolBatchCancellation(name, id, () => services.cancel(run))
    try {
      let result: ToolResult
      let images: AgentToolImage[] = []
      try {
        // PTC 在复制前检查 JSON，避免 stringify 静默丢失字段或转换非法值。
        const tool = tools.kind === 'ptc' ? { id, name, args: part.args } : copyToolCall(part)
        result = await tools.execute(tool, {
          ...context,
          toolCallId: id,
          sessionId: session.id,
          modelCallId,
          stageImage: staging.stageImage,
        })
        images = staging.take(result)
      } catch (error) {
        result = failure(error)
      }
      if (!isCurrent()) return false
      return await commitResult(part, result, images)
    } finally {
      run.scriptRunning = false
      if (tools.kind === 'ptc' && tools.stopped) controller.abort()
      release()
      staging.dispose()
    }
  }

  const questions = calls.filter((part) => part.tool_name === 'ask_user')
  if (questions.length) {
    // 提问必须独占回复。混合批次只记录提问的校验错误，不执行其余工具。
    if (calls.length > 1) {
      for (const part of questions) {
        if (!isCurrent()) return
        await commitResult(part, {
          success: false,
          output: 'TOOL_BATCH_CONSTRAINT：ask_user 必须独占一次模型响应，本批所有工具均未执行。',
        })
      }
      pending.clear()
      return
    }
    const question = questions[0]!
    try {
      tools.validate(copyToolCall(question))
    } catch (error) {
      await commitResult(question, failure(error))
      return
    }
    // 问题和选项已在调用参数中。只有用户提交回答才会追加一条结果。
    pending.set(question.tool_call_id, 'waiting')
    return 'waiting'
  }
  for (const part of calls) {
    if (!isCurrent()) return
    const success = await executeOne(part)
    // 后续编辑可能依赖前一步的效果，只有独立观察工具失败后才继续。
    if (!success && !tools.isIndependentOfSiblings(part.tool_name)) {
      pending.clear()
      return
    }
  }
}

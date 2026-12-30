import { shallowRef } from 'vue'
import { enabledApiCapabilities } from '@/config/apiCapabilities'
import { buildSystemPrompt } from '../prompts/system'
import type { ToolExecutionContext, ToolResult } from '../runtime/toolTypes'
import type { ToolCall } from '../transport/AgentClient'
import { askUserDefinition } from './sdk/askUser'
import type { Authorize } from './shared/protocol'
import { createRunJsDefinition } from './sdk/runJs'
import { PtcSession } from './runtime/session'
import { validate } from './sdk/validateToolCall'

export { validate }

/** 普通聊天只创建工具入口。执行权和超时由会话在加载编辑器前同步取得。 */
export function createPtcEntry(allow: Authorize = () => enabledApiCapabilities.has('agent')) {
  const session = shallowRef<PtcSession>()
  const controller = new AbortController()
  async function execute(call: ToolCall, context: ToolExecutionContext): Promise<ToolResult> {
    const args = validate(call)
    if (!args) throw Error('TOOL_NOT_FOUND: ' + call.name)
    session.value ??= new PtcSession(allow)
    return session.value.execute(args, {
      ...context,
      signal: AbortSignal.any([context.signal, controller.signal]),
    })
  }
  return {
    get definitions() {
      return [askUserDefinition, createRunJsDefinition(allow)]
    },
    get prompt() {
      return buildSystemPrompt(allow)
    },
    validate,
    execute,
    get memory() {
      return session.value?.memory
    },
    captureInput: () => session.value?.captureInput(),
    get stopped() {
      return controller.signal.aborted
    },
    stop() {
      controller.abort()
    },
    dispose() {
      controller.abort()
      session.value?.dispose()
    },
  }
}

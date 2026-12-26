import { shallowRef } from 'vue'
import { enabledApiCapabilities } from '@/config/apiCapabilities'
import { buildSystemPrompt } from '../prompts/system'
import type { ToolExecutionContext, ToolResult } from '../runtime/toolTypes'
import type { ToolCall } from '../transport/AgentClient'
import { askUserDefinition } from './askUser'
import type { Authorize } from './protocol'
import { createRunJsDefinition } from './runJs'
import type { PtcTurn } from './turn'
import { validate } from './validateToolCall'

export { validate }

/** 普通聊天和提问不会加载编辑服务或启动 Worker。授权来自宿主，每次操作重新检查。 */
export function createPtcEntry(allow: Authorize = () => enabledApiCapabilities.has('agent')) {
  const turn = shallowRef<PtcTurn>()
  const controller = new AbortController()
  async function execute(call: ToolCall, context: ToolExecutionContext): Promise<ToolResult> {
    const args = validate(call)
    if (!args) throw Error('TOOL_NOT_FOUND: ' + call.name)
    const { PtcTurn } = await import('./turn')
    if (!context.isCurrent()) throw Error('TOOL_CONTEXT_EXPIRED')
    turn.value ??= new PtcTurn(allow)
    return turn.value.execute(args, {
      ...context,
      signal: AbortSignal.any([context.signal, controller.signal]),
    })
  }
  return {
    definitions: [askUserDefinition, createRunJsDefinition(allow)],
    prompt: buildSystemPrompt(allow),
    validate,
    execute,
    get memory() {
      return turn.value?.memory
    },
    captureInput: () => turn.value?.captureInput(),
    get stopped() {
      return controller.signal.aborted
    },
    stop() {
      controller.abort()
    },
    dispose() {
      controller.abort()
      turn.value?.dispose()
    },
  }
}

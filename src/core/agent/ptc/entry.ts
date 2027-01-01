import { enabledApiCapabilities } from '@/config/apiCapabilities'
import { buildSystemPrompt } from '../prompts/system'
import type { ToolExecutionContext, ToolResult } from '../runtime/toolTypes'
import type { ToolCall } from '../transport/AgentClient'
import { askUserDefinition } from './sdk/askUser'
import type { Authorize } from './shared/protocol'
import { createRunJsDefinition } from './sdk/runJs'
import { executeScript } from './runtime/execute'
import { validate } from './sdk/validateToolCall'

export { validate }

/** 普通聊天只创建工具入口。执行权和超时在加载编辑器前同步取得。 */
export function createPtcEntry(allow: Authorize = () => enabledApiCapabilities.has('agent')) {
  async function execute(call: ToolCall, context: ToolExecutionContext): Promise<ToolResult> {
    const args = validate(call)
    if (!args) throw Error('TOOL_NOT_FOUND: ' + call.name)
    return executeScript(args, context, allow)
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
  }
}

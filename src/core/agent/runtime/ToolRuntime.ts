import Ajv from 'ajv'
import { agentTools, deprecatedAgentTools, independentToolNames } from './toolDefinitions'
import type { ToolCall } from '../transport/AgentClient'
import type { ToolExecutionContext, ToolResult } from '../tools/types'

/** 前端维护的公开工具契约，模型和本地校验共享同一份 schema；独立工具集合标注同批失败互不影响的只读工具。 */
export { agentTools, independentToolNames }

/** 创建工具运行时，执行器按需加载。 */
export function createToolRuntime() {
  const ajv = new Ajv({ allErrors: true, strict: false })
  // 旧工具的 schema 仍参与校验，保证历史单测能继续验证实现未被误改；
  // 它们不在 agentTools 中，模型侧看不到，也没有注册执行器。
  const validators = new Map(
    [...agentTools, ...deprecatedAgentTools].map((tool) => [
      tool.name,
      ajv.compile(tool.parameters),
    ]),
  )

  /** 使用原 schema 校验参数，不转换类型或填默认值；异常由 Agent 循环转为工具错误结果。 */
  function validate(call: ToolCall) {
    const validator = validators.get(call.name)
    if (!validator) throw new Error(`TOOL_NOT_FOUND: ${call.name}`)
    if (!validator(call.args))
      throw new Error(
        `TOOL_ARGUMENTS_INVALID: ${independentToolNames.has(call.name) ? 'invalid_arguments ' : ''}${ajv.errorsText(validator.errors)}`,
      )
  }

  /** 校验和加载执行器都不会改动工程。加载后再次核对归属，阻止已取消的调用。 */
  async function execute(call: ToolCall, context: ToolExecutionContext): Promise<ToolResult> {
    validate(call)
    context.signal.throwIfAborted()
    if (!context.isCurrent()) throw new Error('TOOL_CONTEXT_EXPIRED')
    const tools = await import('../tools')
    context.signal.throwIfAborted()
    if (!context.isCurrent()) throw new Error('TOOL_CONTEXT_EXPIRED')
    return tools.executeTool(call.name, call.args, context)
  }

  /** 同批中失败是否只影响本次调用；只读观察工具之间没有前置依赖。 */
  function isIndependentOfSiblings(name: string) {
    return independentToolNames.has(name)
  }

  return { validate, execute, isIndependentOfSiblings }
}

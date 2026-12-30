import Ajv from 'ajv'
import { serializeJson } from '@/core/asset/files/json'
import type { ToolCall } from '../../transport/AgentClient'
import { askUserDefinition } from './askUser'
import { runJsParameters } from './runJs'
import type { RunJsArgs } from '../shared/sdk.generated'

const ajv = new Ajv({ strict: false, ownProperties: true })
const validators = new Map([
  [askUserDefinition.name, ajv.compile(askUserDefinition.parameters)],
  ['run_js', ajv.compile(runJsParameters)],
])

export function validate(call: ToolCall) {
  const validator = validators.get(call.name)
  if (!validator) throw Error('TOOL_NOT_FOUND: ' + call.name)
  if (!validator(call.args))
    throw Error('TOOL_ARGUMENTS_INVALID: ' + ajv.errorsText(validator.errors))
  if (call.name === 'run_js') {
    // OpenCode 可能把 \S 当作整串匹配，纯空白检查留在本地。
    for (const field of ['description', 'script']) {
      if (!String(call.args[field]).trim())
        throw Error(`TOOL_ARGUMENTS_INVALID: ${field} 不能全为空白`)
    }
    if (call.args.mode === 'file') {
      const path = String(call.args.script)
      const parts = path.split('/').slice(1)
      if (
        !path.startsWith('/') ||
        !path.toLowerCase().endsWith('.js') ||
        parts[0]?.toLowerCase() === '__internal__' ||
        parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))
      )
        throw Error('TOOL_ARGUMENTS_INVALID: 需要工程内独立 .js 文件的绝对路径')
    }
    try {
      return JSON.parse(serializeJson(call.args)) as RunJsArgs
    } catch {
      throw Error('TOOL_ARGUMENTS_INVALID: 参数必须能无损表示为 JSON')
    }
  }
}

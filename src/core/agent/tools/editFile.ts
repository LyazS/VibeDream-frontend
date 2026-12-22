import { executeTextMutation } from './writeFile'
import type { ToolDefinition, ToolExecutionContext } from './types'

export function executeEditFile(args: Record<string, unknown>, context: ToolExecutionContext) {
  return executeTextMutation('edit_file', args, context)
}
/** @deprecated 仅供旧模式兼容。PTC 请用 fs.readText 读取全文，修改后用 fs.writeText 写回。 */
export const editFileTool: ToolDefinition = {
  name: 'edit_file',
  execute: executeEditFile,
} as ToolDefinition

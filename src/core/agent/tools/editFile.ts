import { executeTextMutation } from './writeFile'
import type { ToolDefinition, ToolExecutionContext } from './types'

export function executeEditFile(args: Record<string, unknown>, context: ToolExecutionContext) {
  return executeTextMutation('edit_file', args, context)
}
export const editFileTool: ToolDefinition = {
  name: 'edit_file',
  execute: executeEditFile,
} as ToolDefinition

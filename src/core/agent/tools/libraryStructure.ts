import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure } from './libraryEditShared'
import { runLibraryCommand } from '@/core/asset/files/libraryStructure'
export async function executeLibraryStructure(
  tool: 'mkdir' | 'rename' | 'move' | 'delete',
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    return buildToolSuccess(tool, await runLibraryCommand(tool, args, context))
  } catch (error) {
    return buildLibraryToolFailure(tool, error)
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.mkdir。 */
export const mkdirTool: ToolDefinition = {
  name: 'mkdir',
  execute: (args, context) => executeLibraryStructure('mkdir', args, context),
} as ToolDefinition

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.move。 */
export const renameTool: ToolDefinition = {
  name: 'rename',
  execute: (args, context) => executeLibraryStructure('rename', args, context),
} as ToolDefinition

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.move。 */
export const moveTool: ToolDefinition = {
  name: 'move',
  execute: (args, context) => executeLibraryStructure('move', args, context),
} as ToolDefinition

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.delete。 */
export const deleteTool: ToolDefinition = {
  name: 'delete',
  execute: (args, context) => executeLibraryStructure('delete', args, context),
} as ToolDefinition

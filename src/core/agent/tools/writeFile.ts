import { useUnifiedStore } from '@/core/unifiedStore'
import { mutateText, type TextMutation } from '@/core/asset/files/text'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import { assertWritableLibraryPath } from './libraryFileView'

export async function executeTextMutation(
  tool: 'write_file' | 'edit_file',
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    const key = tool === 'write_file' ? 'content' : 'edits'
    if (
      Object.keys(args).some((k) => k !== 'path' && k !== key) ||
      typeof args.path !== 'string' ||
      (key === 'content'
        ? typeof args.content !== 'string'
        : !Array.isArray(args.edits) || args.edits.length < 1 || args.edits.length > 20)
    )
      throw new LibraryToolError('invalid_arguments', '请提供 path 和 ' + key)
    assertWritableLibraryPath(args.path)
    const scope = useUnifiedStore().captureLibraryContext()
    const result = await mutateText(
      args.path,
      args as TextMutation,
      {
        ...scope,
        signal: context.signal,
        assertActive() {
          if (!context.isCurrent() || scope.projectId !== context.projectId)
            throw new LibraryToolError('workspace_changed', '工具执行归属已失效')
          scope.assertActive()
        },
      },
      () => {},
    )
    return buildToolSuccess(tool, result)
  } catch (error) {
    return buildLibraryToolFailure(tool, error)
  }
}
export function executeWriteFile(args: Record<string, unknown>, context: ToolExecutionContext) {
  return executeTextMutation('write_file', args, context)
}
/** @deprecated 仅供旧模式兼容。PTC 请用 fs.write。 */
export const writeFileTool: ToolDefinition = {
  name: 'write_file',
  execute: executeWriteFile,
} as ToolDefinition

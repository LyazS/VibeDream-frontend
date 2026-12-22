/** compile_effect：强制重编译自定义效果包并返回去重后的报错。 */

import { useUnifiedStore } from '@/core/unifiedStore'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import { isCustomEffectDirectory, resolveLibraryEntry } from './libraryFileView'

const RENDERER_NOT_READY = '预览渲染器未初始化'

function assertCurrent(context: ToolExecutionContext): void {
  context.signal.throwIfAborted()
  if (!context.isCurrent()) {
    throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
  }
}

export async function executeCompileEffect(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    assertCurrent(context)
    const path = args.path
    if (typeof path !== 'string' || !path.trim()) {
      throw new LibraryToolError('invalid_arguments', 'path 必须是非空字符串。')
    }
    const entry = resolveLibraryEntry(path)
    if (entry.kind !== 'directory' || !isCustomEffectDirectory(entry.directory)) {
      throw new LibraryToolError('not_an_effect_package', '路径不是 custom-effect 效果包目录。', {
        path: entry.path,
      })
    }

    const store = useUnifiedStore()
    try {
      const result = await store.recompileCustomEffectPackage(entry.directory.id)
      assertCurrent(context)
      const messages = [
        ...new Set(result.failures.map((failure) => failure.message).filter(Boolean)),
      ]
      return buildToolSuccess('compile_effect', {
        path: entry.path,
        compiledItemCount: result.compiledItemIds.length,
        failures: messages.map((message) => ({ message })),
        compileSkipped: null,
      })
    } catch (error) {
      assertCurrent(context)
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes(RENDERER_NOT_READY)) {
        return buildToolSuccess('compile_effect', {
          path: entry.path,
          compiledItemCount: 0,
          failures: [],
          compileSkipped: 'renderer_not_ready',
        })
      }
      return buildToolSuccess('compile_effect', {
        path: entry.path,
        compiledItemCount: 0,
        failures: [{ message }],
        compileSkipped: null,
      })
    }
  } catch (error) {
    return buildLibraryToolFailure('compile_effect', error)
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 effects.compile。 */
export const compileEffectTool: ToolDefinition = {
  name: 'compile_effect',
  execute: executeCompileEffect,
} as ToolDefinition

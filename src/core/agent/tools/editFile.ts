/** edit_file：按行锚点局部编辑文本资产。 */

import { isTextAsset } from '@/core/asset/types'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import {
  applyTextEdits,
  resolveLibraryEntry,
  splitTextContent,
  type TextEditOperation,
} from './libraryFileView'
import { assertWritableLibraryPath } from '../skills/internalLibrary'
import { readTextAssetContent } from './readFile'

function assertCurrent(context: ToolExecutionContext): void {
  context.signal.throwIfAborted()
  if (!context.isCurrent()) {
    throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
  }
}

function readRequiredString(args: Record<string, unknown>, field: string): string {
  const value = args[field]
  if (typeof value !== 'string' || !value) {
    throw new LibraryToolError('invalid_arguments', `${field} 必须是非空字符串。`)
  }
  return value
}

function readEdits(value: unknown): TextEditOperation[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) {
    throw new LibraryToolError('invalid_arguments', 'edits 必须是 1–20 条的数组。')
  }
  return value as TextEditOperation[]
}

export async function executeEditFile(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    assertCurrent(context)
    const path = readRequiredString(args, 'path')
    assertWritableLibraryPath(path)
    const expectedRevision = readRequiredString(args, 'expectedRevision')
    const edits = readEdits(args.edits)

    const entry = resolveLibraryEntry(path)
    if (entry.kind === 'directory') {
      throw new LibraryToolError('is_directory', '路径指向文件夹，不能编辑。', {
        path: entry.path,
      })
    }
    if (!isTextAsset(entry.asset)) {
      throw new LibraryToolError('read_only_view', '该资产正文只读，不能编辑。', {
        path: entry.path,
        family: entry.asset.family,
      })
    }

    const current = await readTextAssetContent(entry.asset.id, context)
    if (current.revision !== expectedRevision) {
      throw new LibraryToolError('content_conflict', '正文已被其他操作修改，请重读后重试。', {
        currentRevision: current.revision,
        totalLines: splitTextContent(current.content).lines.length,
        updatedAt: entry.asset.updatedAt,
      })
    }

    const applied = applyTextEdits(current.content, edits)
    if (applied.content === current.content) {
      return buildToolSuccess('edit_file', {
        path: entry.path,
        changed: false,
        noChange: true,
        revision: current.revision,
        appliedEdits: applied.appliedEdits,
        beforeLines: applied.beforeLines,
        afterLines: applied.afterLines,
        diff: applied.diff,
        historyDescription: null,
      })
    }

    const store = useUnifiedStore()
    const saved = await store.saveTextContentWithHistory(entry.asset.id, applied.content, {
      expectedRevision,
    })
    assertCurrent(context)
    if (!saved.success) {
      if (saved.code === 'content_conflict') {
        const latest = await store.ensureTextContent(entry.asset.id)
        throw new LibraryToolError('content_conflict', '正文已被其他操作修改，请重读后重试。', {
          currentRevision: latest.success ? latest.revision : null,
          totalLines: latest.success ? splitTextContent(latest.content).lines.length : null,
        })
      }
      if (saved.code === 'workspace_changed') {
        throw new LibraryToolError('workspace_changed', saved.error)
      }
      throw new LibraryToolError(saved.code ?? 'persistence_failed', saved.error)
    }

    return buildToolSuccess('edit_file', {
      path: entry.path,
      changed: true,
      revision: saved.revision,
      appliedEdits: applied.appliedEdits,
      beforeLines: applied.beforeLines,
      afterLines: applied.afterLines,
      diff: applied.diff,
      historyDescription: saved.historyDescription ?? null,
    })
  } catch (error) {
    return buildLibraryToolFailure('edit_file', error)
  }
}

export const editFileTool: ToolDefinition = {
  name: 'edit_file',
  execute: executeEditFile,
} as ToolDefinition

/** write_file：按路径新建或整篇覆盖文本资产。 */

import { isTextAsset } from '@/core/asset/types'
import {
  getTextByteLength,
  TEXT_FILE_EXTENSIONS,
  type TextFileExtension,
} from '@/core/text-assets/textFileDefinitions'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import { getAssetPath, resolveLibraryTarget, splitTextContent } from './libraryFileView'
import { assertWritableLibraryPath } from '../skills/internalLibrary'
import { readTextAssetContent } from './readFile'

/** 文本资产单次写入上限；与 text 格式 maxBytes 一致。 */
export const MAX_TEXT_WRITE_BYTES = 1024 * 1024
function assertCurrent(context: ToolExecutionContext): void {
  context.signal.throwIfAborted()
  if (!context.isCurrent()) {
    throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
  }
}

function readString(args: Record<string, unknown>, field: string): string {
  const value = args[field]
  if (typeof value !== 'string') {
    throw new LibraryToolError('invalid_arguments', `${field} 必须是字符串。`)
  }
  return value
}

function resolveTextExtension(name: string): TextFileExtension {
  const lower = name.toLowerCase()
  const ext = TEXT_FILE_EXTENSIONS.find((candidate) => lower.endsWith(candidate))
  if (!ext) {
    throw new LibraryToolError(
      'unsupported_extension',
      `不支持的文本扩展名：${name}。允许：${TEXT_FILE_EXTENSIONS.join(', ')}`,
    )
  }
  return ext
}

export async function executeWriteFile(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    assertCurrent(context)
    const path = readString(args, 'path')
    assertWritableLibraryPath(path)
    const content = readString(args, 'content')
    const expectedRevision = args.expectedRevision
    if (
      expectedRevision !== undefined &&
      (typeof expectedRevision !== 'string' || !expectedRevision)
    ) {
      throw new LibraryToolError('invalid_arguments', 'expectedRevision 必须是非空字符串。')
    }
    if (getTextByteLength(content) > MAX_TEXT_WRITE_BYTES) {
      throw new LibraryToolError('content_too_large', '正文超过 1 MiB 上限。', {
        maxBytes: MAX_TEXT_WRITE_BYTES,
      })
    }

    const store = useUnifiedStore()
    const target = resolveLibraryTarget(path)

    if (target.kind === 'directory') {
      throw new LibraryToolError('is_directory', '路径指向文件夹，不能作为文件写入。', {
        path: target.path,
        suggestion: 'glob_files',
      })
    }

    if (target.kind === 'asset') {
      if (!isTextAsset(target.asset)) {
        throw new LibraryToolError('read_only_view', '该资产正文只读，不能写入。', {
          path: target.path,
          family: target.asset.family,
        })
      }
      if (expectedRevision === undefined) {
        throw new LibraryToolError(
          'revision_required',
          '覆盖已有文本资产必须提供 expectedRevision，请先 read_file 获取。',
          { path: target.path },
        )
      }
      const saved = await store.saveTextContentWithHistory(target.asset.id, content, {
        expectedRevision,
      })
      assertCurrent(context)
      if (!saved.success) {
        if (saved.code === 'content_conflict') {
          const current = await store.ensureTextContent(target.asset.id)
          const currentLines = current.success
            ? splitTextContent(current.content).lines.length
            : null
          throw new LibraryToolError('content_conflict', '正文已被其他操作修改，请重读后重写。', {
            currentRevision: current.success ? current.revision : null,
            totalLines: currentLines,
            updatedAt: store.getAsset(target.asset.id)?.updatedAt ?? null,
          })
        }
        if (saved.code === 'workspace_changed') {
          throw new LibraryToolError('workspace_changed', saved.error)
        }
        throw new LibraryToolError(saved.code ?? 'persistence_failed', saved.error)
      }

      return buildToolSuccess('write_file', {
        path: target.path,
        action: 'updated',
        revision: saved.revision,
        byteLength: getTextByteLength(content),
        lineCount: splitTextContent(content).lines.length,
        historyDescription: saved.historyDescription ?? null,
      })
    }

    // 新建：父目录已由 resolveLibraryTarget 确保存在。
    const ext = resolveTextExtension(target.name)
    const created = await store.createTextFile({
      name: target.name,
      ext,
      parentDirectoryId: target.parentDirectory.id,
      content,
    })
    assertCurrent(context)
    if (!created.success) {
      throw new LibraryToolError(created.code ?? 'persistence_failed', created.error)
    }

    const createdPath = getAssetPath(created.asset)
    const written = await readTextAssetContent(created.asset.id, context)
    return buildToolSuccess('write_file', {
      path: createdPath,
      action: 'created',
      revision: written.revision,
      byteLength: getTextByteLength(content),
      lineCount: splitTextContent(content).lines.length,
      historyDescription: null,
    })
  } catch (error) {
    return buildLibraryToolFailure('write_file', error)
  }
}

export const writeFileTool: ToolDefinition = {
  name: 'write_file',
  execute: executeWriteFile,
} as ToolDefinition

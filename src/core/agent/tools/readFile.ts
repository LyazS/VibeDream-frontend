import { canReadText, readTextSource } from '@/core/asset/files/text'
/** read_file 按资产库路径读取文本正文或文件说明文档。 */

import { isTextAsset, type UnifiedLibraryAssetData } from '@/core/asset/types'
import { generateAssetDocument } from '../services/assetDocument'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import {
  isInternalPath,
  readInternalContent,
  resolveInternalEntry,
} from '../skills/internalLibrary'
import { resolveLibraryEntry, splitTextContent, type ResolvedLibraryEntry } from './libraryFileView'

const DEFAULT_LIMIT = 200
const MAX_LIMIT = 2000

interface ReadWindow {
  totalLines: number
  offset: number
  lines: Array<{ n: number; text: string }>
  truncated: boolean
}

function readWindow(content: string, offset: number, limit: number): ReadWindow {
  const { lines } = splitTextContent(content)
  const startIndex = offset - 1
  const windowLines = lines.slice(startIndex, startIndex + limit)
  return {
    totalLines: lines.length,
    offset,
    lines: windowLines.map((text, index) => ({ n: startIndex + index + 1, text })),
    truncated: startIndex + limit < lines.length,
  }
}

function normalizeView(value: unknown): 'content' | 'meta' {
  if (value === undefined) return 'content'
  if (value === 'content' || value === 'meta') return value
  throw new LibraryToolError('invalid_arguments', "view 只能是 'content' 或 'meta'。")
}

function normalizeOffset(value: unknown): number {
  if (value === undefined) return 1
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new LibraryToolError('invalid_arguments', 'offset 必须是大于等于 1 的整数。')
  }
  return value
}

function normalizeLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_LIMIT
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw new LibraryToolError('invalid_arguments', `limit 必须是 1–${MAX_LIMIT} 的整数。`)
  }
  return value
}

function readPathArgument(args: Record<string, unknown>): string {
  const path = args.path
  if (typeof path !== 'string' || !path.trim()) {
    throw new LibraryToolError('invalid_arguments', 'path 必须是非空字符串。')
  }
  return path
}

function assertCurrent(context: ToolExecutionContext): void {
  context.signal.throwIfAborted()
  if (!context.isCurrent()) {
    throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
  }
}

function textAssetEnvelope(
  entry: ResolvedLibraryEntry & { kind: 'asset' },
): Record<string, unknown> {
  const asset = entry.asset
  return {
    path: entry.path,
    name: asset.name,
    family: asset.family,
    format: asset.format,
    mimeType: asset.content.mimeType ?? null,
    byteLength: asset.content.byteLength,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
  }
}

/** 读取文本资产正文；错误码按工具契约转换。 */
export async function readTextAssetContent(
  asset: UnifiedLibraryAssetData,
  context: ToolExecutionContext,
): Promise<{ content: string; revision: string }> {
  const result = await readTextSource(asset, context.signal)
  assertCurrent(context)
  if (!result.success) {
    if (result.code === 'content_missing' || result.code === 'missing') {
      throw new LibraryToolError('content_missing', '正文文件缺失。')
    }
    if (['workspace_changed', 'invalid_data', 'content_too_large'].includes(result.code)) {
      throw new LibraryToolError(result.code, result.error)
    }
    if (result.code === 'item_not_found') {
      throw new LibraryToolError('path_not_found', '读取期间文件已被移除。')
    }
    throw new LibraryToolError('read_failed', result.error || '读取正文失败。')
  }
  return { content: result.content, revision: result.revision }
}
/** 读取 `/__internal__/` 下的只读文档；返回结构与文本资产一致，revision 恒为 null。 */
function readInternalFileEnvelope(
  input: string,
  options: { view: 'content' | 'meta'; offset: number; limit: number },
) {
  const entry = resolveInternalEntry(input)
  if (entry.kind === 'directory') {
    throw new LibraryToolError('is_directory', '路径指向内部目录，请用 glob_files 浏览。', {
      path: entry.path,
      suggestion: 'glob_files',
    })
  }

  const envelope = {
    path: entry.path,
    name: entry.name,
    family: 'text' as const,
    format: entry.format ?? 'text.md',
    mimeType: entry.mimeType ?? null,
    byteLength: entry.byteLength ?? 0,
    createdAt: null,
    updatedAt: null,
    internal: true,
  }
  if (options.view === 'meta') {
    return buildToolSuccess('read_file', {
      ...envelope,
      document: 'meta',
      totalLines: null,
      offset: options.offset,
      returnedLines: 0,
      truncated: false,
      revision: null,
      lines: [],
    })
  }

  const window = readWindow(readInternalContent(entry), options.offset, options.limit)
  return buildToolSuccess('read_file', {
    ...envelope,
    document: 'content',
    totalLines: window.totalLines,
    offset: window.offset,
    returnedLines: window.lines.length,
    truncated: window.truncated,
    revision: null,
    lines: window.lines,
  })
}

export async function executeReadFile(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    assertCurrent(context)
    const view = normalizeView(args.view)
    const offset = normalizeOffset(args.offset)
    const limit = normalizeLimit(args.limit)
    const requestPath = readPathArgument(args)
    if (isInternalPath(requestPath)) {
      return readInternalFileEnvelope(requestPath, { view, offset, limit })
    }
    const entry = resolveLibraryEntry(requestPath)

    if (entry.kind === 'directory') {
      throw new LibraryToolError('is_directory', '路径指向目录，请用 glob_files 浏览。', {
        path: entry.path,
        suggestion: 'glob_files',
      })
    }

    const asset = entry.asset
    if (isTextAsset(asset) || canReadText(asset)) {
      if (view === 'meta') {
        return buildToolSuccess('read_file', {
          ...textAssetEnvelope(entry),
          document: 'meta',
          totalLines: null,
          offset,
          returnedLines: 0,
          truncated: false,
          revision: null,
          lines: [],
        })
      }
      const { content, revision } = await readTextAssetContent(asset, context)
      const window = readWindow(content, offset, limit)
      return buildToolSuccess('read_file', {
        ...textAssetEnvelope(entry),
        document: 'content',
        totalLines: window.totalLines,
        offset: window.offset,
        returnedLines: window.lines.length,
        truncated: window.truncated,
        revision,
        lines: window.lines,
      })
    }

    const generated = generateAssetDocument(asset)
    assertCurrent(context)
    if (view === 'meta') {
      return buildToolSuccess('read_file', {
        ...textAssetEnvelope(entry),
        document: 'meta',
        docKind: generated.docKind,
        totalLines: null,
        offset,
        returnedLines: 0,
        truncated: false,
        revision: null,
        sourceUpdatedAt: generated.sourceUpdatedAt,
        lines: [],
      })
    }
    const window = readWindow(generated.document, offset, limit)
    return buildToolSuccess('read_file', {
      ...textAssetEnvelope(entry),
      document: 'generated',
      docKind: generated.docKind,
      totalLines: window.totalLines,
      offset: window.offset,
      returnedLines: window.lines.length,
      truncated: window.truncated,
      revision: null,
      sourceUpdatedAt: generated.sourceUpdatedAt,
      lines: window.lines,
    })
  } catch (error) {
    return buildLibraryToolFailure('read_file', error)
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.readText 或 fs.stat。 */
export const readFileTool: ToolDefinition = {
  name: 'read_file',
  execute: executeReadFile,
} as ToolDefinition

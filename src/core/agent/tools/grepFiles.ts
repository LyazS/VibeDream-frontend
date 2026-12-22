import { canReadText, readTextSource } from '@/core/asset/files/text'
/** grep_files 逐行搜索文本文件、生成文档和 `/__internal__` 技能文档。 */

import { isTextAsset, type UnifiedLibraryAssetData } from '@/core/asset/types'
import { getTextByteLength } from '@/core/text-assets/textFileDefinitions'
import { generateAssetDocument } from '../services/assetDocument'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import { resolveLibraryEntry } from './libraryFileView'
import { traverseLibraryDirectory } from './libraryTraversal'
import { isInternalPath, listInternalDescendants } from '../skills/internalLibrary'
import {
  compileGrepPattern,
  GREP_MAX_BYTES,
  GREP_MAX_FILES,
  splitGrepLines,
} from './utils/grepPattern'

type GrepInclude = 'text' | 'media' | 'all'
type GrepOutputMode = 'content' | 'files_with_matches' | 'count'

const DEFAULT_MAX_MATCHES = 50
const DEFAULT_TIMEOUT_MS = 8000

interface GrepMatch {
  path: string
  source: 'text' | 'media-view'
  line: number
  text: string
  context?: { before: string[]; after: string[] }
}

interface GrepFileSource {
  path: string
  read: () => Promise<
    { source: 'text' | 'media-view'; content: string; bytes: number } | { error: string }
  >
}

function assertCurrent(context: ToolExecutionContext): void {
  context.signal.throwIfAborted()
  if (!context.isCurrent()) {
    throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
  }
}

function normalizeInclude(value: unknown): GrepInclude {
  if (value === undefined) return 'all'
  if (value === 'text' || value === 'media' || value === 'all') return value
  throw new LibraryToolError('invalid_arguments', 'include 只能是 text / media / all。')
}

function normalizeOutputMode(value: unknown): GrepOutputMode {
  if (value === undefined) return 'content'
  if (value === 'content' || value === 'files_with_matches' || value === 'count') return value
  throw new LibraryToolError(
    'invalid_arguments',
    'outputMode 只能是 content / files_with_matches / count。',
  )
}

function normalizeInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  field: string,
): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new LibraryToolError('invalid_arguments', `${field} 必须是 ${min}–${max} 的整数。`)
  }
  return value
}

function normalizeBoolean(value: unknown, fallback: boolean, field: string): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') {
    throw new LibraryToolError('invalid_arguments', `${field} 必须是布尔值。`)
  }
  return value
}

async function readSearchableContent(
  asset: UnifiedLibraryAssetData,
  context: ToolExecutionContext,
): Promise<{ source: 'text' | 'media-view'; content: string; bytes: number } | { error: string }> {
  if (canReadText(asset)) {
    const result = await readTextSource(asset, context.signal)
    assertCurrent(context)
    if (!result.success) return { error: result.code ?? 'read_failed' }
    return { source: 'text', content: result.content, bytes: getTextByteLength(result.content) }
  }
  const generated = generateAssetDocument(asset)
  return {
    source: 'media-view',
    content: generated.document,
    bytes: getTextByteLength(generated.document),
  }
}

/** 资产库分支按目录收集可搜索的文件，include 区分正文和生成文档。 */
function collectLibrarySources(
  root: Parameters<typeof traverseLibraryDirectory>[0],
  include: GrepInclude,
  context: ToolExecutionContext,
): GrepFileSource[] {
  const sources: GrepFileSource[] = []
  traverseLibraryDirectory(root, {
    visit: (entry) => {
      if (entry.kind !== 'file') return
      const asset = entry.asset
      if (!asset) return
      const isText = canReadText(asset)
      if (isTextAsset(asset) && !isText) return
      if (include === 'text' && !isText) return
      if (include === 'media' && isText) return
      sources.push({ path: entry.path, read: () => readSearchableContent(asset, context) })
    },
  })
  return sources
}

/** `/__internal__` 分支：文档全部是文本，`include: 'media'` 时为空。 */
function collectInternalSources(rootPath: string, include: GrepInclude): GrepFileSource[] {
  if (include === 'media') return []
  return listInternalDescendants(rootPath)
    .entries.filter((entry) => entry.kind === 'file')
    .map((entry) => ({
      path: entry.path,
      read: async () => ({
        source: 'text' as const,
        content: entry.content ?? '',
        bytes: entry.byteLength ?? 0,
      }),
    }))
}

interface GrepScanOptions {
  matcher: RegExp
  outputMode: GrepOutputMode
  maxMatches: number
  contextLines: number
  timeoutMs: number
  context: ToolExecutionContext
}

interface GrepScanResult {
  files: Map<string, number>
  matches: GrepMatch[]
  skipped: Array<{ path: string; reason: string }>
  scannedFiles: number
  scannedBytes: number
  totalMatches: number
  stopReason: string | null
}

/** 资产库与内部目录共用同一套逐文件扫描上限、超时和输出规则。 */
async function scanSources(
  sources: GrepFileSource[],
  options: GrepScanOptions,
): Promise<GrepScanResult> {
  const files = new Map<string, number>()
  const matches: GrepMatch[] = []
  const skipped: Array<{ path: string; reason: string }> = []
  const deadline = Date.now() + options.timeoutMs
  const stop = {
    reason: null as string | null,
  }
  let scannedFiles = 0
  let scannedBytes = 0
  let totalMatches = 0

  for (const file of sources) {
    assertCurrent(options.context)
    if (scannedFiles >= GREP_MAX_FILES) {
      stop.reason = 'max_files'
      break
    }
    if (Date.now() > deadline) {
      stop.reason = 'timeout'
      break
    }
    if (scannedBytes >= GREP_MAX_BYTES) {
      stop.reason = 'max_bytes'
      break
    }
    if (totalMatches >= options.maxMatches) {
      stop.reason = 'max_matches'
      break
    }

    const read = await file.read()
    if ('error' in read) {
      skipped.push({ path: file.path, reason: read.error })
      continue
    }
    scannedFiles += 1
    scannedBytes += read.bytes
    if (scannedBytes > GREP_MAX_BYTES) {
      stop.reason = 'max_bytes'
      break
    }

    const lines = splitGrepLines(read.content)
    let fileMatches = 0
    for (let index = 0; index < lines.length; index += 1) {
      if ((index & 1023) === 0 && Date.now() > deadline) {
        stop.reason = 'timeout'
        break
      }
      if (totalMatches >= options.maxMatches) {
        stop.reason = 'max_matches'
        break
      }
      const text = lines[index]!
      if (!options.matcher.test(text)) continue
      totalMatches += 1
      fileMatches += 1
      if (options.outputMode === 'content') {
        const before =
          options.contextLines > 0
            ? lines.slice(Math.max(0, index - options.contextLines), index)
            : []
        const after =
          options.contextLines > 0 ? lines.slice(index + 1, index + 1 + options.contextLines) : []
        matches.push({
          path: file.path,
          source: read.source,
          line: index + 1,
          text,
          ...(options.contextLines > 0 ? { context: { before, after } } : {}),
        })
      }
    }
    if (fileMatches > 0) files.set(file.path, fileMatches)
    if (stop.reason === 'max_matches') break
  }

  return {
    files,
    matches,
    skipped,
    scannedFiles,
    scannedBytes,
    totalMatches,
    stopReason: stop.reason,
  }
}

export async function executeGrepFiles(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    assertCurrent(context)
    const pattern = args.pattern
    if (typeof pattern !== 'string' || !pattern) {
      throw new LibraryToolError('invalid_arguments', 'pattern 必须是非空字符串。')
    }
    const startPath = typeof args.path === 'string' && args.path ? args.path : '/'
    const include = normalizeInclude(args.include)
    const outputMode = normalizeOutputMode(args.outputMode)
    const caseSensitive = normalizeBoolean(args.caseSensitive, false, 'caseSensitive')
    const contextLines = normalizeInteger(args.contextLines, 0, 0, 3, 'contextLines')
    const maxMatches = normalizeInteger(args.maxMatches, DEFAULT_MAX_MATCHES, 1, 200, 'maxMatches')
    const timeoutMs = normalizeInteger(args.timeoutMs, DEFAULT_TIMEOUT_MS, 1000, 15000, 'timeoutMs')

    let matcher: RegExp
    try {
      matcher = compileGrepPattern(pattern, caseSensitive)
    } catch (error) {
      throw new LibraryToolError(
        'invalid_pattern',
        error instanceof Error ? error.message : String(error),
      )
    }

    const internal = isInternalPath(startPath)
    let rootLabel: string
    let sources: GrepFileSource[]
    if (internal) {
      const listing = listInternalDescendants(startPath)
      rootLabel = listing.root.path
      sources = collectInternalSources(startPath, include)
    } else {
      const root = resolveLibraryEntry(startPath)
      if (root.kind !== 'directory') {
        throw new LibraryToolError('path_invalid', 'grep 起点须指向目录。', {
          path: root.path,
        })
      }
      rootLabel = root.path
      sources = collectLibrarySources(root.directory, include, context)
    }
    sources.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))

    const scan = await scanSources(sources, {
      matcher,
      outputMode,
      maxMatches,
      contextLines,
      timeoutMs,
      context,
    })

    const sortedFiles = [...scan.files.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, count]) => ({ path, count }))

    if (outputMode === 'content')
      scan.matches.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line))

    const result: Record<string, unknown> = {
      pattern,
      root: rootLabel,
      ...(internal ? { internal: true } : {}),
      matchCount: scan.totalMatches,
      matches: outputMode === 'content' ? scan.matches : [],
      scanned: { files: scan.scannedFiles, bytes: scan.scannedBytes },
      skipped: scan.skipped,
      truncated: scan.stopReason !== null,
      ...(outputMode !== 'content' ? { files: sortedFiles } : {}),
      ...(scan.stopReason ? { stopReason: scan.stopReason } : {}),
    }
    if (outputMode === 'count') {
      result.counts = sortedFiles.map((file) => ({ path: file.path, count: file.count }))
    }

    return buildToolSuccess('grep_files', result)
  } catch (error) {
    return buildLibraryToolFailure('grep_files', error)
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.grep。 */
export const grepFilesTool: ToolDefinition = {
  name: 'grep_files',
  execute: executeGrepFiles,
} as ToolDefinition

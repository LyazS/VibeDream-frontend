/** glob_files 按 glob 模式列出资产库的目录和文件。 */

import type { UnifiedLibraryAssetData } from '@/core/asset/types'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import { resolveLibraryEntry } from './libraryFileView'
import { traverseLibraryDirectory, type LibraryTraversalEntry } from './libraryTraversal'
import { compileGlobPattern } from './utils/globPattern'
import { isInternalPath, listInternalDescendants } from '../skills/internalLibrary'

type GlobInclude = 'files' | 'directories' | 'all'
type GlobFamily = 'text' | 'media' | 'font' | 'binary'

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 500

function assertCurrent(context: ToolExecutionContext): void {
  context.signal.throwIfAborted()
  if (!context.isCurrent()) {
    throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
  }
}

function normalizeInclude(value: unknown): GlobInclude {
  if (value === undefined) return 'files'
  if (value === 'files' || value === 'directories' || value === 'all') return value
  throw new LibraryToolError('invalid_arguments', 'include 只能是 files / directories / all。')
}

function normalizeFamily(value: unknown): GlobFamily | undefined {
  if (value === undefined) return undefined
  if (value === 'text' || value === 'media' || value === 'font' || value === 'binary') {
    return value
  }
  throw new LibraryToolError('invalid_arguments', 'family 只能是 text / media / font / binary。')
}

function normalizeLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_LIMIT
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw new LibraryToolError('invalid_arguments', `limit 必须是 1–${MAX_LIMIT} 的整数。`)
  }
  return value
}

function buildEntry(entry: LibraryTraversalEntry, asset: UnifiedLibraryAssetData) {
  return {
    path: entry.path,
    kind: 'file' as const,
    family: asset.family,
    bytes: asset.content.byteLength,
    updatedAt: asset.updatedAt,
    ...(entry.owner === 'custom-effect' ? { owner: entry.owner } : {}),
  }
}

/**
 * `/__internal__` 只读文档树复用资产库的 pattern / include / family / limit 语义，
 * 只是条目全部来自内部目录，并带 `internal: true` 标记。
 */
function globInternalListing(
  startPath: string,
  options: {
    pattern: string
    include: GlobInclude
    family?: GlobFamily
    limit: number
    matcher: RegExp
  },
) {
  const listing = listInternalDescendants(startPath)
  const results: Array<
    | { path: string; kind: 'file'; family: 'text'; bytes: number; internal: true }
    | { path: string; kind: 'directory'; internal: true }
  > = []

  for (const entry of listing.entries) {
    if (entry.kind === 'directory') {
      if (options.include === 'files' || options.family) continue
      if (options.matcher.test(entry.relativePath)) {
        results.push({ path: entry.path, kind: 'directory', internal: true })
      }
      continue
    }

    if (options.include === 'directories') continue
    if (options.family && options.family !== 'text') continue
    if (!options.matcher.test(entry.relativePath)) continue
    results.push({
      path: entry.path,
      kind: 'file',
      family: 'text',
      bytes: entry.byteLength ?? 0,
      internal: true,
    })
  }

  const truncated = results.length > options.limit
  return buildToolSuccess('glob_files', {
    root: listing.root.path,
    pattern: options.pattern,
    internal: true,
    entries: results.slice(0, options.limit),
    scannedDirectories: listing.scannedDirectories,
    truncated,
    ...(truncated
      ? {
          hint: `结果超过 ${options.limit} 条，请缩小 path 或使用更具体的 pattern。`,
        }
      : {}),
  })
}
export async function executeGlobFiles(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    assertCurrent(context)
    const pattern = args.pattern
    if (typeof pattern !== 'string' || !pattern.trim()) {
      throw new LibraryToolError('invalid_arguments', 'pattern 必须是非空字符串。')
    }
    const startPath = typeof args.path === 'string' && args.path ? args.path : '/'
    const include = normalizeInclude(args.include)
    const family = normalizeFamily(args.family)
    const limit = normalizeLimit(args.limit)

    let matcher: RegExp
    try {
      matcher = compileGlobPattern(pattern)
    } catch (error) {
      throw new LibraryToolError(
        'invalid_pattern',
        error instanceof Error ? error.message : String(error),
      )
    }
    if (isInternalPath(startPath)) {
      return globInternalListing(startPath, {
        pattern,
        include,
        limit,
        matcher,
        ...(family ? { family } : {}),
      })
    }

    const root = resolveLibraryEntry(startPath)
    if (root.kind !== 'directory') {
      throw new LibraryToolError('path_invalid', 'glob 起点须指向目录。', {
        path: root.path,
      })
    }

    const results: Array<
      | ReturnType<typeof buildEntry>
      | {
          path: string
          kind: 'directory'
          owner?: 'custom-effect'
        }
    > = []

    const traversal = traverseLibraryDirectory(root.directory, {
      shouldStop: () => results.length > limit,
      visit: (entry) => {
        if (entry.kind === 'directory') {
          if (include === 'files' || family) return
          if (matcher.test(entry.relativePath)) {
            results.push({
              path: entry.path,
              kind: 'directory',
              ...(entry.owner === 'custom-effect' ? { owner: entry.owner } : {}),
            })
          }
          return
        }

        if (include === 'directories') return
        const asset = entry.asset
        if (!asset) return
        if (family && asset.family !== family) return
        if (!matcher.test(entry.relativePath)) return
        results.push(buildEntry(entry, asset))
      },
    })

    const sorted = results.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    const truncated = sorted.length > limit
    const entries = sorted.slice(0, limit)

    return buildToolSuccess('glob_files', {
      root: root.path,
      pattern,
      entries,
      scannedDirectories: traversal.scannedDirectories,
      truncated,
      ...(truncated
        ? {
            hint: `结果超过 ${limit} 条，请缩小 path 或使用更具体的 pattern。`,
          }
        : {}),
    })
  } catch (error) {
    return buildLibraryToolFailure('glob_files', error)
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.glob。 */
export const globFilesTool: ToolDefinition = {
  name: 'glob_files',
  execute: executeGlobFiles,
} as ToolDefinition

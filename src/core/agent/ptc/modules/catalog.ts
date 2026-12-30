import { yieldToMain } from '@/core/utils/abortable'
import { assetFiles, type FileOperationContext as Files } from '@/core/asset/files'
import { resolveLibraryEntry, parseLibraryPath } from '@/core/asset/files/libraryFileView'
import { textFormats } from '@/core/asset/files/text'
import { compileGlobPattern } from '@/core/asset/files/globPattern'
import { compileGrepPattern, GREP_MAX_BYTES, GREP_MAX_FILES } from '@/core/asset/files/grepPattern'
import {
  isInternalPath,
  listInternalDescendants,
  readInternalContent,
  resolveInternalEntry,
} from '../../skills/internalLibrary'
import { check, record, PtcError } from '../shared/protocol'
import type { Entry, LineHit, GrepResult, FileHit } from '../shared/sdk.generated'

export function readDocument(path: string) {
  return readInternalContent(resolveInternalEntry(path))
}

function root(v: unknown = '/') {
  check(typeof v === 'string' && v.startsWith('/'), '需要工程绝对路径', 'path_invalid')
  return '/' + parseLibraryPath(v).segments.join('/')
}
async function entries(fs: Files, path: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (isInternalPath(path)) {
    const file = (path: string) => ({
      path,
      kind: 'file' as const,
      family: 'text' as const,
      format: 'text.md' as const,
    })
    const directory = (path: string) => ({
      path,
      kind: 'directory' as const,
      format: 'directory' as const,
    })
    const listing = listInternalDescendants(path)
    const items = listing.entries.map((e) => (e.kind === 'file' ? file(e.path) : directory(e.path)))
    return {
      items: items.sort((a, b) => a.path.localeCompare(b.path)),
      verify: () => signal.throwIfAborted(),
    }
  }
  const { items, verify } = await assetFiles.scan(fs, path)
  return { items: items.sort((a, b) => a.path.localeCompare(b.path)), verify }
}
function bounded(n: unknown, low: number, high: number) {
  check(
    typeof n === 'number' && Number.isSafeInteger(n) && n >= low && n <= high,
    '搜索参数越界',
    'invalid_range',
  )
  return n
}
function pattern(value: unknown, sensitive?: boolean) {
  check(typeof value === 'string' && value.length <= 200, '模式非法', 'invalid_pattern')
  try {
    return sensitive === undefined
      ? compileGlobPattern(value)
      : compileGrepPattern(value, sensitive)
  } catch {
    throw new PtcError('invalid_pattern', '搜索模式非法')
  }
}
export async function glob(fs: Files, value: unknown, signal: AbortSignal, opts: unknown = {}) {
  record(opts, ['path', 'family', 'include', 'limit'])
  const { include = 'files', family, limit = 100 } = opts,
    path = root(opts.path)
  check(include === 'files' || include === 'all' || include === 'directories')
  check(
    family === undefined ||
      family === 'media' ||
      family === 'text' ||
      family === 'binary' ||
      family === 'font',
  )
  const max = bounded(limit, 1, 500),
    matcher = pattern(value)
  const found: Entry[] = []
  const { items, verify } = await entries(fs, path, signal)
  let truncated = false
  for (const [i, item] of items.entries()) {
    if (i && i % 128 === 0) await yieldToMain(signal)
    if (
      item.kind === 'file'
        ? include === 'directories' || (family && family !== item.family)
        : include === 'files' || family
    )
      continue
    if (!matcher.test(item.path.slice(path === '/' ? 1 : path.length + 1))) continue
    if (found.length === max) {
      truncated = true
      break
    }
    const owner =
      !item.path.startsWith('/__internal__/') &&
      resolveLibraryEntry(item.path).owner === 'custom-effect'
        ? { owner: 'custom-effect' as const }
        : {}
    found.push({
      ...owner,
      path: item.path,
      kind: item.kind,
      ...(item.kind === 'file' ? { family: item.family } : {}),
    } as Entry)
  }
  verify()
  return { entries: found, truncated }
}
export function stat(fs: Files, path: unknown) {
  check(typeof path === 'string')
  const info = assetFiles.stat(fs, path)
  const item = resolveLibraryEntry(path)
  check(
    item.kind === 'asset' &&
      info.kind === 'file' &&
      info.status !== 'invalid' &&
      info.status !== 'unsupported',
    '需要已登记的文件',
    'unsupported_asset_type',
  )
  const { asset } = item
  const { family, format, byteLength, capabilities, width, height, shape, dtype } = info
  const result = {
    path: info.path,
    family,
    format,
    byteLength,
    capabilities,
    updatedAt: asset.updatedAt,
  }
  if ('mediaType' in asset) {
    const { mediaType, duration } = asset
    return {
      ...result,
      media: { mediaType, ...(mediaType === 'audio' ? {} : { width, height }), duration },
    }
  }
  return { ...result, ...(shape ? { array: { shape, dtype } } : {}) }
}
export async function grep(fs: Files, value: unknown, signal: AbortSignal, opts: unknown = {}) {
  record(opts, ['path', 'caseSensitive', 'contextLines', 'maxMatches', 'timeoutMs', 'outputMode'])
  const {
    caseSensitive = false,
    contextLines = 0,
    maxMatches = 50,
    timeoutMs = 8000,
    outputMode = 'content',
  } = opts
  check(
    typeof caseSensitive === 'boolean' &&
      ['files_with_matches', 'count', 'content'].some((m) => m === outputMode),
  )
  const context = bounded(contextLines, 0, 3),
    limit = bounded(maxMatches, 1, 200),
    deadline = Date.now() + bounded(timeoutMs, 1000, 15000)
  const matcher = pattern(value, caseSensitive)
  const { items, verify } = await entries(fs, root(opts.path), signal)
  const files = items.filter((e) => e.kind === 'file' && textFormats.includes(e.format))
  const result: GrepResult<LineHit | FileHit | string> = {
    matches: [],
    matchCount: 0,
    scanned: { files: 0, bytes: 0, skipped: [] },
    truncated: false,
  }
  const scan = result.scanned
  signal.throwIfAborted()
  const worker = new Worker(new URL('./grep.worker.ts', import.meta.url), { type: 'module' })
  try {
    for (const { path } of files) {
      signal.throwIfAborted()
      if (Date.now() >= deadline) {
        result.stopReason = 'timeout'
        break
      }
      if (scan.files >= GREP_MAX_FILES) {
        result.stopReason = 'max_files'
        break
      }
      if (result.matchCount >= limit) {
        result.stopReason = 'max_matches'
        break
      }
      let content: string
      try {
        content = (await assetFiles.readSource(fs, path)).content
      } catch (e) {
        signal.throwIfAborted()
        if (e instanceof Error && 'code' in e && e.code === 'workspace_changed') throw e
        scan.skipped.push({ path, reason: e instanceof Error ? e.message : '读取失败' })
        continue
      }
      signal.throwIfAborted()
      scan.files++
      scan.bytes += new TextEncoder().encode(content).length
      if (scan.bytes > GREP_MAX_BYTES) {
        result.stopReason = 'max_bytes'
        break
      }
      const batch = await new Promise<{ hits: Omit<LineHit, 'path'>[]; more: boolean } | null>(
        (resolve, reject) => {
          const timer = setTimeout(() => finish(null), Math.max(0, deadline - Date.now()))
          const abort = () => {
            cleanup()
            reject(signal.reason)
          }
          function cleanup() {
            worker.onmessage = worker.onerror = null
            clearTimeout(timer)
            signal.removeEventListener('abort', abort)
          }
          function finish(data: null | { hits: Omit<LineHit, 'path'>[]; more: boolean }) {
            cleanup()
            resolve(data)
          }
          signal.addEventListener('abort', abort, { once: true })
          worker.onmessage = ({ data }) => finish(data)
          worker.onerror = () => {
            cleanup()
            reject(new PtcError('read_failed', '无法运行搜索'))
          }
          try {
            worker.postMessage({ matcher, content, limit: limit - result.matchCount, context })
          } catch (error) {
            cleanup()
            reject(error)
          }
        },
      )
      if (!batch) {
        result.stopReason = 'timeout'
        break
      }
      const count = batch.hits.length
      if (count) {
        result.matchCount += count
        if (outputMode === 'content')
          result.matches.push(...batch.hits.map((hit) => ({ path, ...hit })))
        else result.matches.push(outputMode === 'count' ? { path, count } : path)
      }
      if (batch.more) {
        result.stopReason = 'max_matches'
        break
      }
    }
    verify()
    result.truncated = !!result.stopReason
    return result
  } finally {
    worker.terminate()
  }
}

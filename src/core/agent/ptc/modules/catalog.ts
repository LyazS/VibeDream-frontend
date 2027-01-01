import { abortable, yieldToMain } from '@/core/utils/abortable'
import { assetFiles, type FileOperationContext } from '@/core/asset/files'
import { parseLibraryPath } from '@/core/asset/files/libraryFileView'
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
import type { GrepBatch, GrepJob } from './grep.worker'

type Files = FileOperationContext & { readonly signal: AbortSignal }

export function readDocument(path: string) {
  return readInternalContent(resolveInternalEntry(path))
}

function root(v: unknown = '/') {
  check(typeof v === 'string' && v.startsWith('/'), '需要工程绝对路径', 'path_invalid')
  return '/' + parseLibraryPath(v).segments.join('/')
}
async function entries(fs: Files, path: string) {
  fs.signal.throwIfAborted()
  return isInternalPath(path) ? internalEntries(fs, path) : assetFiles.scan(fs, path)
}

function byPath(a: { path: string }, b: { path: string }) {
  return a.path.localeCompare(b.path)
}
function internalEntries(fs: Files, path: string) {
  const listing = listInternalDescendants(path)
  check(fs.allow('list', listing.root.path), '无权列出此目录', 'unavailable')
  const items = listing.entries
    .map(({ kind, path }) =>
      kind === 'file'
        ? { kind, path, owner: undefined, family: 'text', format: 'text.md', assetId: undefined }
        : { kind, path, owner: undefined, format: 'directory' },
    )
    .filter((item) => fs.allow('list', item.path, item.format))
  return { root: listing.root.path, items }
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
export async function glob(fs: Files, value: unknown, opts: unknown = {}) {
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
  const { items, root: canonicalRoot } = await entries(fs, path)
  const prefixLength = canonicalRoot === '/' ? 1 : canonicalRoot.length + 1
  const candidates = []
  for (const [i, item] of items.entries()) {
    if (i && i % 128 === 0) await yieldToMain(fs.signal)
    if (
      item.kind === 'file'
        ? include === 'directories' || (family && family !== item.family)
        : include === 'files' || family
    )
      continue
    if (!matcher.test(item.path.slice(prefixLength))) continue
    candidates.push(item)
  }
  fs.signal.throwIfAborted()
  const found: Entry[] = candidates
    .sort(byPath)
    .slice(0, max)
    .map(
      (item) =>
        ({
          ...(item.owner === 'custom-effect' ? { owner: item.owner } : {}),
          path: item.path,
          kind: item.kind,
          ...(item.kind === 'file' ? { family: item.family } : {}),
        }) as Entry,
    )
  return { entries: found, truncated: candidates.length > max }
}
export function stat(fs: Files, path: unknown) {
  check(typeof path === 'string')
  const info = assetFiles.stat(fs, path)
  check(
    info.kind === 'file' && info.status !== 'invalid' && info.status !== 'unsupported',
    '需要已登记的文件',
    'unsupported_asset_type',
  )
  const { family, format, byteLength, capabilities, updatedAt } = info
  const { mediaType, width, height, duration, shape, dtype } = info
  const result = { path: info.path, family, format, byteLength, capabilities, updatedAt }
  if (mediaType)
    return {
      ...result,
      media: { mediaType, ...(mediaType === 'audio' ? {} : { width, height }), duration },
    }
  return { ...result, ...(shape ? { array: { shape, dtype } } : {}) }
}
export async function grep(fs: Files, value: unknown, opts: unknown = {}) {
  const script = fs.signal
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
    duration = bounded(timeoutMs, 1000, 15000)
  const matcher = pattern(value, caseSensitive)
  const directory = root(opts.path)
  script.throwIfAborted()
  const timeout = new AbortController()
  const signal = AbortSignal.any([script, timeout.signal])
  const readContext = { ...fs, signal }
  const deadline = performance.now() + duration
  const timer = setTimeout(() => timeout.abort(), duration)
  // 定时器打断挂起的读取。同步扫描或连续微任务期间，定时器可能还没机会执行。
  const checkDeadline = () => {
    if (performance.now() >= deadline) timeout.abort()
    signal.throwIfAborted()
  }
  const result: GrepResult<LineHit | FileHit | string> = {
    matches: [],
    matchCount: 0,
    scanned: { files: 0, bytes: 0, skipped: [] },
    truncated: false,
  }
  const scan = result.scanned
  let worker: Worker | undefined
  try {
    const { items } = await abortable(entries(readContext, directory), signal)
    checkDeadline()
    const candidates = []
    for (const item of items) {
      checkDeadline()
      if (item.kind === 'file' && textFormats.includes(item.format)) candidates.push(item)
    }
    for (const item of candidates.sort(byPath)) {
      checkDeadline()
      const { path } = item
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
        content = (
          await abortable(
            assetFiles.readSource(readContext, path, { assetId: item.assetId }),
            signal,
          )
        ).content
      } catch (e) {
        checkDeadline()
        if (e instanceof Error && 'code' in e && e.code === 'workspace_changed') throw e
        scan.skipped.push({ path, reason: e instanceof Error ? e.message : '读取失败' })
        continue
      }
      checkDeadline()
      scan.files++
      scan.bytes += new TextEncoder().encode(content).length
      if (scan.bytes > GREP_MAX_BYTES) {
        result.stopReason = 'max_bytes'
        break
      }
      const current = (worker ??= new Worker(new URL('./grep.worker.ts', import.meta.url), {
        type: 'module',
      }))
      const batch = await abortable(
        new Promise<GrepBatch>((resolve, reject) => {
          current.onmessage = ({ data }) => resolve(data)
          current.onerror = current.onmessageerror = () =>
            reject(new PtcError('read_failed', '无法运行搜索'))
          current.postMessage({
            matcher,
            content,
            limit: limit - result.matchCount,
            ...(outputMode === 'content' && { context }),
          } satisfies GrepJob)
        }),
        signal,
      )
      checkDeadline()
      const count = 'hits' in batch ? batch.hits.length : batch.count
      if (count) {
        result.matchCount += count
        if ('hits' in batch) result.matches.push(...batch.hits.map((hit) => ({ path, ...hit })))
        else result.matches.push(outputMode === 'count' ? { path, count } : path)
      }
      if (batch.more) {
        result.stopReason = 'max_matches'
        break
      }
    }
  } catch (error) {
    script.throwIfAborted()
    if (!timeout.signal.aborted) throw error
    result.stopReason = 'timeout'
  } finally {
    clearTimeout(timer)
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      worker.terminate()
    }
  }
  script.throwIfAborted()
  result.truncated = !!result.stopReason
  return result
}

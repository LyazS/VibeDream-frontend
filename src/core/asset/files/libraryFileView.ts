/**
 * 资产库路径视图：路径解析、行窗口切片、换行风格保持与行锚点编辑。
 *
 * 本模块通过统一仓库（目录模块与资产模块）访问资产库。
 * 路径用于定位资产库的目录和文件，内部 ID 只在调用栈内使用。
 */

import type { VirtualDirectory } from '@/core/directory/types'
import type { UnifiedLibraryAssetData } from '@/core/asset/types'
import { useUnifiedStore } from '@/core/unifiedStore'
import { buildCanonicalDirectoryPath as buildDirectoryPath } from '@/core/directory/directoryPath'
import { getLibraryNameKey, normalizeLibraryName } from '@/core/directory/libraryName'
import { AssetFileError as LibraryToolError } from './errors'

export type LibraryEntryOwner = 'library' | 'custom-effect'

export type ResolvedLibraryEntry =
  | {
      kind: 'directory'
      directory: VirtualDirectory
      path: string
      parentPath: string | null
      owner: LibraryEntryOwner
    }
  | {
      kind: 'asset'
      asset: UnifiedLibraryAssetData
      path: string
      parentPath: string
      owner: LibraryEntryOwner
    }

export function sameLibraryEntry(a: ResolvedLibraryEntry, b: ResolvedLibraryEntry) {
  return (
    a.path === b.path &&
    (a.kind === 'directory'
      ? b.kind === 'directory' && b.directory === a.directory
      : b.kind === 'asset' && b.asset === a.asset)
  )
}

export interface ParsedLibraryPath {
  segments: string[]
  /** 输入是否以 `/` 结尾；目录两种写法都接受，文件忽略该标记。 */
  trailingSlash: boolean
}

export interface MissingLibraryLeaf {
  kind: 'missing'
  parentDirectory: VirtualDirectory
  parentPath: string
  name: string
  path: string
  owner: LibraryEntryOwner
}

const CUSTOM_EFFECT_DIRECTORY_TYPE = 'custom-effect'

function getStore() {
  return useUnifiedStore()
}

function getDirectories(): ReadonlyMap<string, VirtualDirectory> {
  return getStore().directories || new Map<string, VirtualDirectory>()
}

function findRootDirectory(): VirtualDirectory | undefined {
  for (const dir of getDirectories().values()) if (dir.parentId === null) return dir
}

/** 资产库目录路径：根为 `/`，其余去掉末尾斜杠。 */
export function formatDirectoryPath(directoryId: string): string {
  const canonical = buildDirectoryPath(directoryId, getDirectories())
  if (!canonical || canonical === '/') return '/'
  return canonical.endsWith('/') ? canonical.slice(0, -1) : canonical
}

export function getDirectoryParentPath(directory: VirtualDirectory): string | null {
  return directory.parentId ? formatDirectoryPath(directory.parentId) : null
}

export function getDirectoryOwner(directoryId: string): LibraryEntryOwner {
  const directories = getDirectories()
  let currentId: string | null = directoryId
  const visited = new Set<string>()
  while (currentId) {
    if (visited.has(currentId)) break
    visited.add(currentId)
    const directory = directories.get(currentId)
    if (!directory) break
    if (directory.type === CUSTOM_EFFECT_DIRECTORY_TYPE) return 'custom-effect'
    currentId = directory.parentId
  }
  return 'library'
}

export function getAssetPath(asset: UnifiedLibraryAssetData): string {
  const parentPath = formatDirectoryPath(asset.parentDirectoryId)
  return parentPath === '/' ? `/${asset.name}` : `${parentPath}/${asset.name}`
}

function isControlCharacter(segment: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(segment)
}

/**
 * 解析资产库绝对路径。拒绝相对路径、反斜杠、空段、`.`、`..` 与控制字符；
 * 目录末尾斜杠可有可无。
 */
export function parseLibraryPath(input: string): ParsedLibraryPath {
  if (typeof input !== 'string' || !input.trim()) {
    throw new LibraryToolError('path_invalid', '路径必须是非空字符串。')
  }
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) {
    throw new LibraryToolError('path_invalid', '路径必须以 / 开头。', { path: input })
  }
  if (trimmed.includes('//'))
    throw new LibraryToolError('path_invalid', '路径不能包含空段。', { path: input })
  if (trimmed.includes('\\')) {
    throw new LibraryToolError('path_invalid', '路径不能包含反斜杠。', { path: input })
  }
  if (/[\u0000-\u001f\u007f-\u009f]/.test(input)) {
    throw new LibraryToolError('path_invalid', '路径不能包含控制字符。', { path: input })
  }

  const trailingSlash = trimmed.length > 1 && trimmed.endsWith('/')
  const body = trimmed.replace(/\/+$/, '')
  if (body === '') {
    return { segments: [], trailingSlash: true }
  }

  const segments = body.split('/').slice(1).map(normalizeLibraryName)
  for (const segment of segments) {
    if (!segment) {
      throw new LibraryToolError('path_invalid', '路径不能包含空段。', { path: input })
    }
    if (segment === '.' || segment === '..') {
      throw new LibraryToolError('path_invalid', '路径不能包含 . 或 .. 段。', { path: input })
    }
    if (isControlCharacter(segment)) {
      throw new LibraryToolError('path_invalid', '路径段不能包含控制字符。', { path: input })
    }
  }

  return { segments, trailingSlash }
}

export function findChildDirectory(
  parent: VirtualDirectory,
  name: string,
): VirtualDirectory | undefined {
  const directories = getDirectories()
  const key = getLibraryNameKey(name)
  for (const childId of parent.childDirIds) {
    const child = directories.get(childId)
    if (child && getLibraryNameKey(child.name) === key) return child
  }
  return undefined
}

export function* directoryAssets(directoryId: string) {
  const store = getStore()
  for (const id of store.getAssetIdsInDirectory(directoryId)) {
    const asset = store.getAsset(id)
    if (!asset || asset.parentDirectoryId !== directoryId)
      throw new LibraryToolError('state_mismatch', '素材所属目录已变化')
    yield asset
  }
}

export function findAssetInDirectory(directoryId: string, name: string) {
  const key = getLibraryNameKey(name)
  for (const asset of directoryAssets(directoryId))
    if (getLibraryNameKey(asset.name) === key) return asset
}

/** 批量移动时每轮独立解析。同一目录只读取一次，提交前不复用旧成员。 */
export function resolveLibraryEntries(paths: string[]) {
  if (paths.length === 1) return [resolveLibraryEntry(paths[0]!)]
  const folders = new Map<string, Map<string, UnifiedLibraryAssetData>>()
  function find(directoryId: string, name: string) {
    let assets = folders.get(directoryId)
    if (!assets) {
      assets = new Map()
      for (const asset of directoryAssets(directoryId))
        assets.set(getLibraryNameKey(asset.name), asset)
      folders.set(directoryId, assets)
    }
    return assets.get(getLibraryNameKey(name))
  }
  return paths.map((path) => resolveLibraryEntry(path, find))
}

function buildDirectoryEntry(directory: VirtualDirectory): ResolvedLibraryEntry {
  return {
    kind: 'directory',
    directory,
    path: formatDirectoryPath(directory.id),
    parentPath: getDirectoryParentPath(directory),
    owner: getDirectoryOwner(directory.id),
  }
}

function buildAssetEntry(asset: UnifiedLibraryAssetData): ResolvedLibraryEntry {
  const parentPath = formatDirectoryPath(asset.parentDirectoryId)
  return {
    kind: 'asset',
    asset,
    path: parentPath === '/' ? `/${asset.name}` : `${parentPath}/${asset.name}`,
    parentPath,
    owner: getDirectoryOwner(asset.parentDirectoryId),
  }
}

/** 解析已存在的目录或文件；不存在返回 path_not_found，中间段是文件返回 path_invalid。 */
export function resolveLibraryEntry(
  input: string,
  findAsset = findAssetInDirectory,
): ResolvedLibraryEntry {
  const parsed = parseLibraryPath(input)
  const root = findRootDirectory()
  if (!root) {
    throw new LibraryToolError('path_not_found', '资产库根目录不存在。', { path: input })
  }
  if (parsed.segments.length === 0) {
    return {
      kind: 'directory',
      directory: root,
      path: '/',
      parentPath: null,
      owner: 'library',
    }
  }

  let current = root
  for (let index = 0; index < parsed.segments.length; index += 1) {
    const segment = parsed.segments[index]!
    const isLast = index === parsed.segments.length - 1
    const childDirectory = findChildDirectory(current, segment)
    if (childDirectory) {
      if (isLast) return buildDirectoryEntry(childDirectory)
      current = childDirectory
      continue
    }

    const asset = findAsset(current.id, segment)
    if (asset) {
      if (!isLast) {
        throw new LibraryToolError('path_invalid', `路径中间段是文件：${segment}`, {
          path: input,
          failedSegment: segment,
        })
      }
      return buildAssetEntry(asset)
    }

    throw new LibraryToolError('path_not_found', `路径不存在：${input.trim()}`, {
      path: input,
      failedSegment: segment,
      resolvedParentPath: formatDirectoryPath(current.id),
    })
  }

  // 循环必然在最后一段返回；保留兜底以满足类型收窄。
  throw new LibraryToolError('path_not_found', `路径不存在：${input.trim()}`, { path: input })
}

/**
 * 解析写入目标：末段可以不存在。父级缺失时返回 path_not_found；
 * 末段已存在时返回对应条目，由调用方按类型分派。
 */
export function resolveLibraryTarget(input: string): ResolvedLibraryEntry | MissingLibraryLeaf {
  const parsed = parseLibraryPath(input)
  if (parsed.segments.length === 0) {
    throw new LibraryToolError('path_invalid', '根目录不能作为文件目标。', { path: input })
  }

  const root = findRootDirectory()
  if (!root) {
    throw new LibraryToolError('path_not_found', '资产库根目录不存在。', { path: input })
  }

  let current = root
  for (let index = 0; index < parsed.segments.length; index += 1) {
    const segment = parsed.segments[index]!
    const isLast = index === parsed.segments.length - 1
    const childDirectory = findChildDirectory(current, segment)
    if (childDirectory) {
      if (isLast) return buildDirectoryEntry(childDirectory)
      current = childDirectory
      continue
    }

    const asset = findAssetInDirectory(current.id, segment)
    if (asset) {
      if (!isLast) {
        throw new LibraryToolError('path_invalid', `路径中间段是文件：${segment}`, {
          path: input,
          failedSegment: segment,
        })
      }
      return buildAssetEntry(asset)
    }

    if (!isLast) {
      throw new LibraryToolError('path_not_found', `路径不存在：${input.trim()}`, {
        path: input,
        failedSegment: segment,
        resolvedParentPath: formatDirectoryPath(current.id),
      })
    }

    const parentPath = formatDirectoryPath(current.id)
    return {
      kind: 'missing',
      parentDirectory: current,
      parentPath,
      name: normalizeLibraryName(segment),
      path:
        parentPath === '/'
          ? `/${normalizeLibraryName(segment)}`
          : `${parentPath}/${normalizeLibraryName(segment)}`,
      owner: getDirectoryOwner(current.id),
    }
  }

  throw new LibraryToolError('path_not_found', `路径不存在：${input.trim()}`, { path: input })
}

export function isCustomEffectDirectory(directory: VirtualDirectory | null | undefined): boolean {
  return directory?.type === CUSTOM_EFFECT_DIRECTORY_TYPE
}

export interface TextFileStyle {
  eol: '\n' | '\r\n'
  trailingNewline: boolean
}

export interface SplitTextContent {
  lines: string[]
  style: TextFileStyle
}

/** 按首个换行判定换行风格；保留文件末尾是否有换行。空文件为 0 行。 */
export function splitTextContent(content: string): SplitTextContent {
  const eolIndex = content.indexOf('\n')
  const eol: '\n' | '\r\n' = eolIndex > 0 && content[eolIndex - 1] === '\r' ? '\r\n' : '\n'
  const trailingNewline = content.endsWith(eol)
  if (content === '') return { lines: [], style: { eol, trailingNewline: false } }
  const body = trailingNewline ? content.slice(0, -eol.length) : content
  return { lines: body.split(eol), style: { eol, trailingNewline } }
}

export function joinTextContent(lines: readonly string[], style: TextFileStyle): string {
  if (lines.length === 0) return ''
  return `${lines.join(style.eol)}${style.trailingNewline ? style.eol : ''}`
}

export type TextEditOperation =
  | {
      op: 'replace'
      startLine: number
      endLine: number
      text?: string
      expect?: string
    }
  | { op: 'insert_before'; line: number; text?: string; expect?: string }
  | { op: 'insert_after'; line: number; text?: string; expect?: string }
  | { op: 'delete'; startLine: number; endLine: number; expect?: string }
  | { op: 'append'; text?: string }

interface NormalizedEdit {
  op: TextEditOperation
  /** 目标数组上的起始下标（纯插入位置或替换起点）。 */
  index: number
  /** 替换/删除的结束下标（不含）；纯插入为 null。 */
  endIndex: number | null
  replacement: string[]
}

function normalizeInsertText(text: string | undefined): string[] {
  if (text === undefined || text === '') return []
  return text.replace(/\r\n/g, '\n').split('\n')
}

function readFiniteLine(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new LibraryToolError('invalid_arguments', `${field} 必须是大于等于 1 的整数。`)
  }
  return value
}

function requireTextEditRecord(edit: unknown, index: number): TextEditOperation {
  if (!edit || typeof edit !== 'object' || Array.isArray(edit)) {
    throw new LibraryToolError('invalid_arguments', `edits[${index}] 必须是对象。`)
  }
  const record = edit as Record<string, unknown>
  const op = record.op
  if (
    op !== 'replace' &&
    op !== 'insert_before' &&
    op !== 'insert_after' &&
    op !== 'delete' &&
    op !== 'append'
  ) {
    throw new LibraryToolError('invalid_arguments', `edits[${index}].op 不合法。`)
  }
  if (record.text !== undefined && typeof record.text !== 'string') {
    throw new LibraryToolError('invalid_arguments', `edits[${index}].text 必须是字符串。`)
  }
  if (record.expect !== undefined && typeof record.expect !== 'string') {
    throw new LibraryToolError('invalid_arguments', `edits[${index}].expect 必须是字符串。`)
  }
  return record as unknown as TextEditOperation
}

export interface ApplyTextEditsResult {
  content: string
  beforeLines: number
  afterLines: number
  appliedEdits: number
  diff: string
}

/**
 * 按行锚点应用编辑。行号 1-based，edits 按行号降序应用，避免位移串扰；
 * 重叠或同行竞争返回 edit_overlap，越界返回 edit_out_of_range。
 */
export function applyTextEdits(
  original: string,
  edits: readonly TextEditOperation[],
  maxDiffLines = 40,
): ApplyTextEditsResult {
  const { lines, style } = splitTextContent(original)
  const totalLines = lines.length
  const normalized: NormalizedEdit[] = edits.map((edit, index) => {
    const record = requireTextEditRecord(edit, index)
    const lineText = (value: unknown, field: string) => {
      const line = readFiniteLine(value, `edits[${index}].${field}`)
      if (line > totalLines) {
        throw new LibraryToolError(
          'edit_out_of_range',
          `edits[${index}] 行号超出范围：${line} > ${totalLines}。`,
          { totalLines },
        )
      }
      return line
    }

    if (record.op === 'append') {
      return {
        op: record,
        index: totalLines,
        endIndex: null,
        replacement: normalizeInsertText(record.text),
      }
    }

    if (record.op === 'insert_before') {
      const line = lineText(record.line, 'line')
      if (record.expect !== undefined) {
        assertExpect([lines[line - 1] ?? ''], record.expect, index)
      }
      return {
        op: record,
        index: line - 1,
        endIndex: null,
        replacement: normalizeInsertText(record.text),
      }
    }

    if (record.op === 'insert_after') {
      const line = lineText(record.line, 'line')
      if (record.expect !== undefined) {
        assertExpect([lines[line - 1] ?? ''], record.expect, index)
      }
      return {
        op: record,
        index: line,
        endIndex: null,
        replacement: normalizeInsertText(record.text),
      }
    }

    const startLine = readFiniteLine(record.startLine, `edits[${index}].startLine`)
    const endLine = readFiniteLine(record.endLine, `edits[${index}].endLine`)
    if (startLine > endLine) {
      throw new LibraryToolError(
        'invalid_arguments',
        `edits[${index}] 的 startLine 必须小于等于 endLine。`,
      )
    }
    if (endLine > totalLines) {
      throw new LibraryToolError(
        'edit_out_of_range',
        `edits[${index}] 行号超出范围：${endLine} > ${totalLines}。`,
        { totalLines },
      )
    }
    if (record.expect !== undefined) {
      assertExpect(lines.slice(startLine - 1, endLine), record.expect, index)
    }
    return {
      op: record,
      index: startLine - 1,
      endIndex: endLine,
      replacement: record.op === 'delete' ? [] : normalizeInsertText(record.text),
    }
  })

  assertNoOverlap(normalized)
  const nextLines = [...lines]
  for (const edit of [...normalized].sort((a, b) => b.index - a.index)) {
    if (edit.endIndex === null) {
      nextLines.splice(edit.index, 0, ...edit.replacement)
    } else {
      nextLines.splice(edit.index, edit.endIndex - edit.index, ...edit.replacement)
    }
  }

  const content = joinTextContent(nextLines, style)
  return {
    content,
    beforeLines: totalLines,
    afterLines: nextLines.length,
    appliedEdits: normalized.length,
    diff: buildUnifiedDiff(lines, nextLines, maxDiffLines),
  }
}

function assertExpect(lines: readonly string[], expect: string, editIndex: number): void {
  if (!lines.join('\n').includes(expect)) {
    throw new LibraryToolError(
      'edit_expect_mismatch',
      `edits[${editIndex}].expect 未在目标行区间中找到，行号可能已漂移。`,
      { expect },
    )
  }
}

function assertNoOverlap(edits: readonly NormalizedEdit[]): void {
  for (let i = 0; i < edits.length; i += 1) {
    for (let j = i + 1; j < edits.length; j += 1) {
      if (editsConflict(edits[i]!, edits[j]!)) {
        throw new LibraryToolError('edit_overlap', 'edits 之间存在重叠或同行竞争。')
      }
    }
  }
}

function editsConflict(a: NormalizedEdit, b: NormalizedEdit): boolean {
  if (a.endIndex === null && b.endIndex === null) return a.index === b.index
  if (a.endIndex === null) return b.index < a.index && a.index < b.endIndex!
  if (b.endIndex === null) return a.index < b.index && b.index < a.endIndex!
  return a.index < b.endIndex && b.index < a.endIndex
}

/** 简化 unified diff：裁剪公共前后缀，中间整段按删除/新增输出。 */
export function buildUnifiedDiff(
  before: readonly string[],
  after: readonly string[],
  maxLines = 40,
): string {
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const removed = before.slice(prefix, before.length - suffix)
  const added = after.slice(prefix, after.length - suffix)
  const output: string[] = ['--- a', '+++ b']
  const oldCount = removed.length
  const newCount = added.length
  const hunks: string[] = [
    `@@ -${prefix + 1},${oldCount} +${prefix + 1},${newCount} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ]
  output.push(...hunks.slice(0, Math.max(0, maxLines - output.length)))
  if (hunks.length + 2 > maxLines) output.push('... diff 已截断')
  return output.join('\n')
}

export function assertWritableLibraryPath(path: unknown) {
  if (
    typeof path === 'string' &&
    parseLibraryPath(path).segments[0]?.toLowerCase() === '__internal__'
  )
    throw new LibraryToolError('internal_read_only', '内部目录只读')
}

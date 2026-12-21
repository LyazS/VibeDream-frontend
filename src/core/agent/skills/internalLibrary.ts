/**
 * Agent 内部目录：`/__internal__/` 的只读虚拟文档树。
 *
 * 文档随应用发布，通过 `read_file`、`glob_files`、`grep_files` 访问。
 * 内部目录在工程资产库之外。写入工具访问内部路径时返回 `internal_read_only`。
 */

import README_DOCUMENT from './documents/README.md?raw'
import CUSTOM_EFFECT_JS_SKILL_DOCUMENT from './documents/skills/custom-effect-js/SKILL.md?raw'
import CLIP_PROPERTIES_SKILL_DOCUMENT from './documents/skills/clip-properties/SKILL.md?raw'
import { LibraryToolError } from '../tools/libraryEditShared'

export const INTERNAL_ROOT_SEGMENT = '__internal__'
export const INTERNAL_ROOT_PATH = `/${INTERNAL_ROOT_SEGMENT}`

export interface InternalEntry {
  kind: 'file' | 'directory'
  /** 规范化后的绝对路径，保留文档里的大小写。 */
  path: string
  name: string
  parentPath: string
  /** 相对内部目录根路径的路径；根目录为空字符串。 */
  relativePath: string
  content?: string
  byteLength?: number
  format?: string
  mimeType?: string
}

interface InternalDocument {
  path: string
  content: string
  format: string
  mimeType: string
}

const DOCUMENTS: readonly InternalDocument[] = [
  {
    path: `${INTERNAL_ROOT_PATH}/README.md`,
    content: README_DOCUMENT,
    format: 'text.md',
    mimeType: 'text/markdown',
  },
  {
    path: `${INTERNAL_ROOT_PATH}/skills/custom-effect-js/SKILL.md`,
    content: CUSTOM_EFFECT_JS_SKILL_DOCUMENT,
    format: 'text.md',
    mimeType: 'text/markdown',
  },
  {
    path: `${INTERNAL_ROOT_PATH}/skills/clip-properties/SKILL.md`,
    content: CLIP_PROPERTIES_SKILL_DOCUMENT,
    format: 'text.md',
    mimeType: 'text/markdown',
  },
]

function pathKey(path: string): string {
  return path.toLowerCase()
}

function utf8ByteLength(content: string): number {
  return new TextEncoder().encode(content).length
}

function buildIndex(): Map<string, InternalEntry> {
  const index = new Map<string, InternalEntry>()
  const root: InternalEntry = {
    kind: 'directory',
    path: INTERNAL_ROOT_PATH,
    name: INTERNAL_ROOT_SEGMENT,
    parentPath: '/',
    relativePath: '',
  }
  index.set(pathKey(root.path), root)

  for (const document of DOCUMENTS) {
    const segments = document.path.split('/').slice(1)
    let parent = root
    for (let index_ = 1; index_ < segments.length; index_ += 1) {
      const isFile = index_ === segments.length - 1
      const path = `/${segments.slice(0, index_ + 1).join('/')}`
      const existing = index.get(pathKey(path))
      if (existing) {
        parent = existing
        continue
      }
      const entry: InternalEntry = isFile
        ? {
            kind: 'file',
            path,
            name: segments[index_]!,
            parentPath: parent.path,
            relativePath: segments.slice(1, index_ + 1).join('/'),
            content: document.content,
            byteLength: utf8ByteLength(document.content),
            format: document.format,
            mimeType: document.mimeType,
          }
        : {
            kind: 'directory',
            path,
            name: segments[index_]!,
            parentPath: parent.path,
            relativePath: segments.slice(1, index_ + 1).join('/'),
          }
      index.set(pathKey(path), entry)
      parent = entry
    }
  }

  return index
}

const INTERNAL_INDEX = buildIndex()

/** 路径是否落在内部目录里；只做前缀判断，不解析也不校验其余段。 */
export function isInternalPath(input: unknown): boolean {
  if (typeof input !== 'string') return false
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return false
  const firstSegment = trimmed.slice(1).split('/')[0] ?? ''
  return firstSegment.toLowerCase() === INTERNAL_ROOT_SEGMENT
}

function parseInternalSegments(input: string): string[] {
  if (typeof input !== 'string' || !input.trim()) {
    throw new LibraryToolError('path_invalid', '路径必须是非空字符串。')
  }
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) {
    throw new LibraryToolError('path_invalid', '路径必须以 / 开头。', { path: input })
  }
  if (trimmed.includes('\\')) {
    throw new LibraryToolError('path_invalid', '路径不能包含反斜杠。', { path: input })
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new LibraryToolError('path_invalid', '路径不能包含控制字符。', { path: input })
  }

  const body = trimmed.replace(/\/+$/, '')
  if (body === '') return []

  const segments = body.split('/').slice(1)
  for (const segment of segments) {
    if (!segment) {
      throw new LibraryToolError('path_invalid', '路径不能包含空段。', { path: input })
    }
    if (segment === '.' || segment === '..') {
      throw new LibraryToolError('path_invalid', '路径不能包含 . 或 .. 段。', { path: input })
    }
    if (/[\u0000-\u001f\u007f]/.test(segment)) {
      throw new LibraryToolError('path_invalid', '路径段不能包含控制字符。', { path: input })
    }
  }
  return segments
}

/**
 * 解析内部路径。根路径 `/__internal__`（可带末尾斜杠）返回目录本身；
 * 缺失段返回 `path_not_found`，中间段是文件返回 `path_invalid`。
 */
export function resolveInternalEntry(input: string): InternalEntry {
  const segments = parseInternalSegments(input)
  if (segments.length === 0 || segments[0]!.toLowerCase() !== INTERNAL_ROOT_SEGMENT) {
    throw new LibraryToolError('path_invalid', '不是内部目录路径。', { path: input })
  }

  let current = INTERNAL_INDEX.get(pathKey(INTERNAL_ROOT_PATH))!
  for (let index = 1; index < segments.length; index += 1) {
    const segment = segments[index]!
    const childPath = `${current.path}/${segment}`
    const child = INTERNAL_INDEX.get(pathKey(childPath))
    if (!child) {
      throw new LibraryToolError('path_not_found', `路径不存在：${input.trim()}`, {
        path: input,
        failedSegment: segment,
        resolvedParentPath: current.path,
      })
    }
    if (index < segments.length - 1 && child.kind === 'file') {
      throw new LibraryToolError('path_invalid', `路径中间段是文件：${segment}`, {
        path: input,
        failedSegment: segment,
      })
    }
    current = child
  }

  return current
}

export interface InternalListing {
  root: InternalEntry
  /** 根目录之下、按路径升序排列的全部条目；`relativePath` 相对根目录。 */
  entries: InternalEntry[]
  scannedDirectories: number
}

/** 列出内部目录下所有后代条目；根路径必须是目录。 */
export function listInternalDescendants(input: string): InternalListing {
  const root = resolveInternalEntry(input)
  if (root.kind !== 'directory') {
    throw new LibraryToolError('path_invalid', '内部目录起点必须是文件夹路径。', {
      path: root.path,
    })
  }

  const prefix = `${pathKey(root.path)}/`
  const entries: InternalEntry[] = []
  let scannedDirectories = 1
  for (const [key, entry] of INTERNAL_INDEX) {
    if (key === pathKey(root.path) || !key.startsWith(prefix)) continue
    if (entry.kind === 'directory') scannedDirectories += 1
    entries.push({
      ...entry,
      relativePath: entry.path.slice(root.path.length + 1),
    })
  }

  entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  return { root, entries, scannedDirectories }
}

/** 读取内部文件正文；目录传入时由调用方先拦截。 */
export function readInternalContent(entry: InternalEntry): string {
  if (entry.kind !== 'file' || entry.content === undefined) {
    throw new LibraryToolError('is_directory', '内部目录不能直接读取，请改用 glob_files 浏览。', {
      path: entry.path,
    })
  }
  return entry.content
}

/** 写入类工具的统一守卫：内部目录只读。 */
export function assertWritableLibraryPath(input: unknown): void {
  if (!isInternalPath(input)) return
  throw new LibraryToolError(
    'internal_read_only',
    '内部目录 /__internal__ 只读，只能用 read_file / glob_files / grep_files 读取。',
    { path: typeof input === 'string' ? input : null },
  )
}

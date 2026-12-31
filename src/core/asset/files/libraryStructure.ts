/**
 * 基于路径的资产库结构工具：mkdir / rename / move / delete。
 *
 * 使用路径定位目录和文件，返回路径、类型与计数。删除预检以轨道名和时间码表示引用片段。
 */

import {
  isBinaryAsset,
  isFontAsset,
  isInvalidAsset,
  isMediaAsset,
  isTextAsset,
  isUnsupportedAsset,
  type UnifiedLibraryAssetData,
} from '@/core/asset/types'
import type { DisplayItem, VirtualDirectory } from '@/core/directory/types'
import {
  hasLibraryName,
  isValidLibraryDirectoryName,
  normalizeLibraryName,
} from '@/core/directory/libraryName'
import { validateTextAssetFileName } from '@/core/text-assets/textFileDefinitions'
import { framesToTimecode } from '@/core/utils/timeUtils'
import { AssetFileError as LibraryToolError } from './errors'
import { assertWritableLibraryPath } from './libraryFileView'
import { useUnifiedStore } from '@/core/unifiedStore'
import {
  formatDirectoryPath,
  getAssetPath,
  isCustomEffectDirectory,
  parseLibraryPath,
  resolveLibraryEntry,
  type ResolvedLibraryEntry,
} from './libraryFileView'

export interface FileCommandContext {
  signal?: AbortSignal
  isCurrent(): boolean
  beforeMove?(): void
  beforeCommit?(): void
}
const MAX_DELETE_PREVIEW_ITEMS = 20
const MAX_TIMELINE_REF_ITEMS = 20

type EntryKind =
  | 'text'
  | 'media'
  | 'font'
  | 'binary'
  | 'unsupported'
  | 'invalid'
  | 'directory'
  | 'effect-package'

interface TimelineRef {
  track: string
  start: string
  end: string
}

function assertCurrent(context: FileCommandContext): void {
  context.signal?.throwIfAborted()
  if (!context.isCurrent()) {
    throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
  }
}

function entryGuard(entry: ResolvedLibraryEntry, context: FileCommandContext) {
  return {
    signal: context.signal,
    beforeCommit() {
      assertCurrent(context)
      const current = resolveLibraryEntry(entry.path)
      if (
        entry.kind === 'directory'
          ? current.kind !== 'directory' || current.directory !== entry.directory
          : current.kind !== 'asset' || current.asset !== entry.asset
      )
        throw new LibraryToolError('state_mismatch', '目标已变化')
      context.beforeCommit?.()
    },
  }
}

function readRequiredString(args: Record<string, unknown>, field: string): string {
  const value = args[field]
  if (typeof value !== 'string' || !value.trim()) {
    throw new LibraryToolError('invalid_arguments', `${field} 必须是非空字符串。`)
  }
  return value
}

function getLatestHistoryDescription(): string | null {
  const commands = useUnifiedStore().getHistorySummary().commands
  const latest = commands[commands.length - 1]
  return latest?.description || null
}

/** 把历史命令抛出的 toolCode 转成工具错误码。 */
function rethrowLibraryError(error: unknown): never {
  if (error instanceof LibraryToolError) throw error
  const code =
    error && typeof error === 'object' && 'toolCode' in error
      ? String((error as { toolCode?: unknown }).toolCode)
      : 'persistence_failed'
  const mapped =
    code === 'item_not_found'
      ? 'path_not_found'
      : code === 'root_directory_protected'
        ? 'root_protected'
        : code === 'not_found'
          ? 'path_not_found'
          : code
  throw new LibraryToolError(mapped, error instanceof Error ? error.message : String(error))
}

function entryKind(asset: UnifiedLibraryAssetData): EntryKind {
  if (isTextAsset(asset)) return 'text'
  if (isMediaAsset(asset)) return 'media'
  if (isFontAsset(asset)) return 'font'
  if (isBinaryAsset(asset)) return 'binary'
  if (isUnsupportedAsset(asset)) return 'unsupported'
  if (isInvalidAsset(asset)) return 'invalid'
  return 'unsupported'
}

function directoryKind(directory: VirtualDirectory): EntryKind {
  return isCustomEffectDirectory(directory) ? 'effect-package' : 'directory'
}

function collectAssetsInDirectory(directoryId: string): UnifiedLibraryAssetData[] {
  return useUnifiedStore()
    .getAllAssets()
    .filter((asset) => asset.parentDirectoryId === directoryId)
}

interface DirectorySubtree {
  directories: VirtualDirectory[]
  assets: UnifiedLibraryAssetData[]
}

function collectDirectorySubtree(root: VirtualDirectory): DirectorySubtree {
  const store = useUnifiedStore()
  const directories: VirtualDirectory[] = []
  const assets: UnifiedLibraryAssetData[] = []
  const queue: VirtualDirectory[] = [root]
  const visited = new Set<string>()
  while (queue.length > 0) {
    const directory = queue.shift()!
    if (visited.has(directory.id)) continue
    visited.add(directory.id)
    directories.push(directory)
    assets.push(...collectAssetsInDirectory(directory.id))
    for (const childId of directory.childDirIds) {
      const child = store.getDirectory(childId)
      if (child) queue.push(child)
    }
  }
  return { directories, assets }
}

function buildTimelineRef(trackId: string, start: number, end: number): TimelineRef {
  const track = useUnifiedStore().getTrack(trackId)
  return {
    track: track?.name ?? '未知轨道',
    start: framesToTimecode(start),
    end: framesToTimecode(end),
  }
}

function collectTimelineRefs(subtree: DirectorySubtree): TimelineRef[] {
  const store = useUnifiedStore()
  const refs: TimelineRef[] = []
  const seen = new Set<string>()
  const effectDirectoryIds = new Set(
    subtree.directories.filter(isCustomEffectDirectory).map((directory) => directory.id),
  )

  for (const asset of subtree.assets) {
    if (!isMediaAsset(asset)) continue
    for (const item of store.timelineItems) {
      if (item.mediaItemId !== asset.id || seen.has(item.id)) continue
      seen.add(item.id)
      refs.push(
        buildTimelineRef(
          item.trackId,
          item.timeRange.timelineStartTime,
          item.timeRange.timelineEndTime,
        ),
      )
    }
  }

  for (const item of store.customEffectItems || []) {
    if (!effectDirectoryIds.has(item.effectDirectoryId) || seen.has(item.id)) continue
    seen.add(item.id)
    refs.push(
      buildTimelineRef(
        item.trackId,
        item.timeRange.timelineStartTime,
        item.timeRange.timelineEndTime,
      ),
    )
  }

  return refs
}

function findChildDirectoryByName(
  parent: VirtualDirectory,
  name: string,
): VirtualDirectory | undefined {
  const store = useUnifiedStore()
  const key = name.toLowerCase()
  return parent.childDirIds
    .map((id) => store.getDirectory(id))
    .find((child): child is VirtualDirectory => Boolean(child && child.name.toLowerCase() === key))
}

function findAssetByName(parentId: string, name: string): UnifiedLibraryAssetData | undefined {
  const key = name.toLowerCase()
  return useUnifiedStore()
    .getAllAssets()
    .find((asset) => asset.parentDirectoryId === parentId && asset.name.toLowerCase() === key)
}

async function executeMkdir(args: Record<string, unknown>, context: FileCommandContext) {
  const path = readRequiredString(args, 'path')
  assertWritableLibraryPath(path)
  const parents = args.parents === true
  const parsed = parseLibraryPath(path)
  if (parsed.segments.length === 0) {
    throw new LibraryToolError('root_protected', '根目录不可创建或重复创建。', { path: '/' })
  }

  const store = useUnifiedStore()
  const rootEntry = resolveLibraryEntry('/')
  if (rootEntry.kind !== 'directory') {
    throw new LibraryToolError('path_not_found', '资产库根目录不存在。')
  }

  let current = rootEntry.directory
  const createdDirectories: string[] = []
  for (let index = 0; index < parsed.segments.length; index += 1) {
    assertCurrent(context)
    const segment = normalizeLibraryName(parsed.segments[index]!)
    const isLast = index === parsed.segments.length - 1
    const child = findChildDirectoryByName(current, segment)
    if (child) {
      if (isLast) {
        throw new LibraryToolError('path_exists', '目标目录已存在。', {
          path: formatDirectoryPath(child.id),
        })
      }
      current = child
      continue
    }

    const asset = findAssetByName(current.id, segment)
    if (asset) {
      throw new LibraryToolError('path_exists', '目标路径已被文件占用。', {
        path: getAssetPath(asset),
      })
    }

    if (!parents && !isLast) {
      // 中间段缺失且 parents=false：按契约返回目录不存在。
      throw new LibraryToolError(
        'directory_not_found',
        '父目录不存在，可使用 parents=true 逐级创建。',
        {
          failedSegment: segment,
          resolvedParentPath: formatDirectoryPath(current.id),
        },
      )
    }
    if (!isValidLibraryDirectoryName(segment)) {
      throw new LibraryToolError('invalid_name', `目录名称不合法：${segment}`)
    }

    const created = await store.createDirectoryWithHistory(segment, current.id)
    assertCurrent(context)
    createdDirectories.push(formatDirectoryPath(created.id))
    current = created
  }

  return {
    path: formatDirectoryPath(current.id),
    createdDirectories,
    historyDescription: getLatestHistoryDescription(),
  }
}

async function executeRename(args: Record<string, unknown>, context: FileCommandContext) {
  const path = readRequiredString(args, 'path')
  assertWritableLibraryPath(path)
  const newNameInput = readRequiredString(args, 'newName')
  const entry = resolveLibraryEntry(path)
  if (entry.kind === 'directory' && entry.directory.parentId === null) {
    throw new LibraryToolError('root_protected', '根目录不可改名。')
  }

  const normalizedName = normalizeLibraryName(newNameInput)
  if (
    !newNameInput.trim() ||
    /[/\\]/.test(normalizedName) ||
    /[\u0000-\u001f\u007f]/.test(normalizedName)
  ) {
    throw new LibraryToolError('invalid_name', '新名称不能包含路径分隔符或控制字符。')
  }

  const store = useUnifiedStore()
  if (entry.kind === 'directory') {
    if (!isValidLibraryDirectoryName(normalizedName)) {
      throw new LibraryToolError('invalid_name', '目录名称不合法。')
    }
    if (entry.directory.name === normalizedName) {
      return {
        path: entry.path,
        previousPath: entry.path,
        kind: 'directory',
        changed: false,
        historyDescription: null,
      }
    }
    const parentId = entry.directory.parentId
    if (
      parentId &&
      hasLibraryName(store.getSiblingItemNames(parentId, entry.directory.id), normalizedName)
    ) {
      throw new LibraryToolError('duplicate_name', '同级已存在同名项目。')
    }
    try {
      await store.renameDirectoryWithHistory(entry.directory.id, normalizedName)
    } catch (error) {
      context.signal?.throwIfAborted()
      rethrowLibraryError(error)
    }
    assertCurrent(context)
    return {
      path: `${entry.parentPath === '/' ? '' : entry.parentPath}/${normalizedName}`,
      previousPath: entry.path,
      kind: 'directory',
      changed: true,
      historyDescription: getLatestHistoryDescription(),
    }
  }

  const asset = entry.asset
  if (isTextAsset(asset)) {
    const resolution = validateTextAssetFileName(normalizedName, asset.ext)
    if (!resolution.ok) {
      throw new LibraryToolError(resolution.code, resolution.error)
    }
  }
  if (
    asset.parentDirectoryId &&
    hasLibraryName(store.getSiblingItemNames(asset.parentDirectoryId, asset.id), normalizedName)
  ) {
    throw new LibraryToolError('duplicate_name', '同级已存在同名项目。')
  }
  if (asset.name === normalizedName) {
    return {
      path: entry.path,
      previousPath: entry.path,
      kind: 'file',
      changed: false,
      historyDescription: null,
    }
  }
  try {
    await store.renameAssetWithHistory(asset.id, normalizedName, entryGuard(entry, context))
  } catch (error) {
    context.signal?.throwIfAborted()
    rethrowLibraryError(error)
  }
  assertCurrent(context)
  const parentPath = formatDirectoryPath(asset.parentDirectoryId)
  return {
    path: parentPath === '/' ? `/${normalizedName}` : `${parentPath}/${normalizedName}`,
    previousPath: entry.path,
    kind: 'file',
    changed: true,
    historyDescription: getLatestHistoryDescription(),
  }
}

async function executeMove(args: Record<string, unknown>, context: FileCommandContext) {
  const paths = args.paths
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 50) {
    throw new LibraryToolError('invalid_arguments', 'paths 必须是 1–50 个路径的数组。')
  }
  const targetDirPath = readRequiredString(args, 'targetDir')
  assertWritableLibraryPath(targetDirPath)
  for (const value of paths) assertWritableLibraryPath(value)
  const targetEntry = resolveLibraryEntry(targetDirPath)
  if (targetEntry.kind !== 'directory') {
    throw new LibraryToolError('directory_not_found', '目标路径须指向目录。', {
      path: targetEntry.path,
    })
  }

  const entries: ResolvedLibraryEntry[] = []
  const seenPaths = new Set<string>()
  const items: DisplayItem[] = []
  for (const value of paths) {
    assertCurrent(context)
    if (typeof value !== 'string' || !value.trim()) {
      throw new LibraryToolError('invalid_arguments', 'paths 只能包含非空字符串。')
    }
    const entry = resolveLibraryEntry(value)
    if (seenPaths.has(entry.path)) {
      throw new LibraryToolError('duplicate_item', 'paths 中存在重复条目。', { path: entry.path })
    }
    seenPaths.add(entry.path)
    if (entry.kind === 'directory' && entry.directory.parentId === null) {
      throw new LibraryToolError('root_protected', '根目录不可移动。')
    }
    entries.push(entry)
    items.push(
      entry.kind === 'directory'
        ? { id: entry.directory.id, type: 'directory' }
        : { id: entry.asset.id, type: 'asset' },
    )
  }

  const store = useUnifiedStore()
  try {
    const verify = () => {
      assertCurrent(context)
      if (
        formatDirectoryPath(targetEntry.directory.id) !== targetEntry.path ||
        entries.some(
          (entry) =>
            (entry.kind === 'directory'
              ? formatDirectoryPath(entry.directory.id)
              : getAssetPath(entry.asset)) !== entry.path,
        )
      )
        throw new LibraryToolError('state_mismatch', '移动目标或来源路径已变化')
      context.beforeMove?.()
    }
    await store.moveLibraryItemsWithHistory(items, targetEntry.directory.id, verify, context.signal)
  } catch (error) {
    context.signal?.throwIfAborted()
    rethrowLibraryError(error)
  }
  assertCurrent(context)

  const moved = entries.map((entry) => {
    const name = entry.kind === 'directory' ? entry.directory.name : entry.asset.name
    return {
      from: entry.path,
      to: targetEntry.path === '/' ? `/${name}` : `${targetEntry.path}/${name}`,
    }
  })
  return {
    moved,
    historyDescription: getLatestHistoryDescription(),
  }
}

function buildDeletePreview(entry: ResolvedLibraryEntry) {
  const subtree: DirectorySubtree =
    entry.kind === 'directory'
      ? collectDirectorySubtree(entry.directory)
      : { directories: [], assets: [entry.asset] }

  const willDelete: Array<{ path: string; kind: EntryKind }> = []
  for (const directory of subtree.directories) {
    willDelete.push({ path: formatDirectoryPath(directory.id), kind: directoryKind(directory) })
  }
  for (const asset of subtree.assets) {
    willDelete.push({ path: getAssetPath(asset), kind: entryKind(asset) })
  }
  const refs = collectTimelineRefs(subtree)
  const effectPackageDeleted = subtree.directories.some(isCustomEffectDirectory)

  return {
    subtree,
    effectPackageDeleted,
    preview: {
      willDelete: willDelete.slice(0, MAX_DELETE_PREVIEW_ITEMS),
      directories: subtree.directories.length,
      assets: subtree.assets.length,
      timelineRefs: {
        count: refs.length,
        items: refs.slice(0, MAX_TIMELINE_REF_ITEMS),
      },
      ...(willDelete.length > MAX_DELETE_PREVIEW_ITEMS
        ? { remainingItems: willDelete.length - MAX_DELETE_PREVIEW_ITEMS }
        : {}),
    },
  }
}

async function executeDelete(args: Record<string, unknown>, context: FileCommandContext) {
  const path = readRequiredString(args, 'path')
  assertWritableLibraryPath(path)
  const recursive = args.recursive === true
  const confirm = args.confirm === true
  const entry = resolveLibraryEntry(path)
  if (entry.kind === 'directory' && entry.directory.parentId === null) {
    throw new LibraryToolError('root_protected', '根目录不可删除。')
  }

  const { subtree, preview, effectPackageDeleted } = buildDeletePreview(entry)
  if (!confirm) {
    return {
      path: entry.path,
      confirmRequired: true,
      preview,
    }
  }

  assertCurrent(context)
  const store = useUnifiedStore()
  const result: Record<string, unknown> = {
    path: entry.path,
    deleted: {
      path: entry.path,
      kind: entry.kind === 'directory' ? directoryKind(entry.directory) : entryKind(entry.asset),
    },
    deletedDirectories: subtree.directories.length,
    deletedAssets: subtree.assets.length,
    removedTimelineClips: 0,
    undoable: false,
  }

  if (entry.kind === 'asset') {
    if (isTextAsset(entry.asset)) {
      await store.deleteTextAssetWithHistory(entry.asset.id, entryGuard(entry, context))
      assertCurrent(context)
      result.undoable = true
      return result
    }
    result.removedTimelineClips = collectTimelineRefs({
      directories: [],
      assets: subtree.assets,
    }).length
    await store.removeAsset(entry.asset.id, entryGuard(entry, context))
    assertCurrent(context)
    return result
  }

  const directory = entry.directory
  const isEmpty = subtree.directories.length === 1 && subtree.assets.length === 0
  if (isEmpty) {
    await store.deleteEmptyDirectoryWithHistory(directory.id)
    assertCurrent(context)
    result.undoable = true
    result.deletedDirectories = 1
    return result
  }

  if (!recursive) {
    throw new LibraryToolError('directory_not_empty', '删除非空目录需要传入 recursive=true。', {
      path: entry.path,
      assets: subtree.assets.length,
      directories: subtree.directories.length,
    })
  }

  const removedMediaRefs = collectTimelineRefs({
    directories: subtree.directories.filter((directory) => !isCustomEffectDirectory(directory)),
    assets: subtree.assets,
  }).length
  const removed = await store.deleteDirectory(directory.id, entryGuard(entry, context))
  assertCurrent(context)
  if (!removed.success) {
    throw new LibraryToolError(
      removed.code ?? 'persistence_failed',
      removed.error || '删除目录失败。',
    )
  }
  result.deletedAssets = removed.deletedMediaIds.length
  result.removedTimelineClips = removedMediaRefs
  if (effectPackageDeleted) {
    result.warning = '已删除效果包目录；引用它的效果片段不会自动清理，可能需要手动移除。'
  }
  return result
}

export async function runLibraryCommand(
  tool: 'mkdir' | 'rename' | 'move' | 'delete',
  args: Record<string, unknown>,
  context: FileCommandContext,
) {
  assertCurrent(context)
  if (tool === 'mkdir') return await executeMkdir(args, context)
  if (tool === 'rename') return await executeRename(args, context)
  if (tool === 'move') return await executeMove(args, context)
  return await executeDelete(args, context)
}

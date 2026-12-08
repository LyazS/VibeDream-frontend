/**
 * 路径版素材库结构工具：mkdir / rename / move / delete。
 *
 * 路径只在调用栈内解析成目录或资产；结果只返回路径、类型与计数，
 * 不暴露目录 ID、素材 ID 或片段 ID。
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
import { useUnifiedStore } from '@/core/unifiedStore'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import { assertWritableLibraryPath } from '../skills/internalLibrary'
import {
  formatDirectoryPath,
  getAssetPath,
  isCustomEffectDirectory,
  parseLibraryPath,
  resolveLibraryEntry,
  type ResolvedLibraryEntry,
} from './libraryFileView'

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

function assertCurrent(context: ToolExecutionContext): void {
  context.signal.throwIfAborted()
  if (!context.isCurrent()) {
    throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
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

async function executeMkdir(args: Record<string, unknown>, context: ToolExecutionContext) {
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
    throw new LibraryToolError('path_not_found', '素材库根目录不存在。')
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
        throw new LibraryToolError('path_exists', '目标文件夹已存在。', {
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
      throw new LibraryToolError('invalid_name', `文件夹名称不合法：${segment}`)
    }

    const created = await store.createDirectoryWithHistory(segment, current.id)
    assertCurrent(context)
    createdDirectories.push(formatDirectoryPath(created.id))
    current = created
  }

  return buildToolSuccess('mkdir', {
    path: formatDirectoryPath(current.id),
    createdDirectories,
    historyDescription: getLatestHistoryDescription(),
  })
}

async function executeRename(args: Record<string, unknown>, context: ToolExecutionContext) {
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
      throw new LibraryToolError('invalid_name', '文件夹名称不合法。')
    }
    if (entry.directory.name === normalizedName) {
      return buildToolSuccess('rename', {
        path: entry.path,
        previousPath: entry.path,
        kind: 'directory',
        changed: false,
        historyDescription: null,
      })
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
      rethrowLibraryError(error)
    }
    assertCurrent(context)
    return buildToolSuccess('rename', {
      path: `${entry.parentPath === '/' ? '' : entry.parentPath}/${normalizedName}`,
      previousPath: entry.path,
      kind: 'directory',
      changed: true,
      historyDescription: getLatestHistoryDescription(),
    })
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
    return buildToolSuccess('rename', {
      path: entry.path,
      previousPath: entry.path,
      kind: 'file',
      changed: false,
      historyDescription: null,
    })
  }
  try {
    await store.renameAssetWithHistory(asset.id, normalizedName)
  } catch (error) {
    rethrowLibraryError(error)
  }
  assertCurrent(context)
  const parentPath = formatDirectoryPath(asset.parentDirectoryId)
  return buildToolSuccess('rename', {
    path: parentPath === '/' ? `/${normalizedName}` : `${parentPath}/${normalizedName}`,
    previousPath: entry.path,
    kind: 'file',
    changed: true,
    historyDescription: getLatestHistoryDescription(),
  })
}

async function executeMove(args: Record<string, unknown>, context: ToolExecutionContext) {
  const paths = args.paths
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 50) {
    throw new LibraryToolError('invalid_arguments', 'paths 必须是 1–50 个路径的数组。')
  }
  const targetDirPath = readRequiredString(args, 'targetDir')
  assertWritableLibraryPath(targetDirPath)
  for (const value of paths) assertWritableLibraryPath(value)
  const targetEntry = resolveLibraryEntry(targetDirPath)
  if (targetEntry.kind !== 'directory') {
    throw new LibraryToolError('directory_not_found', '目标路径不是文件夹。', {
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
    await store.moveLibraryItemsWithHistory(items, targetEntry.directory.id)
  } catch (error) {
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
  return buildToolSuccess('move', {
    moved,
    historyDescription: getLatestHistoryDescription(),
  })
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

async function executeDelete(args: Record<string, unknown>, context: ToolExecutionContext) {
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
    return buildToolSuccess('delete', {
      path: entry.path,
      confirmRequired: true,
      preview,
    })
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
      await store.deleteTextAssetWithHistory(entry.asset.id)
      assertCurrent(context)
      result.undoable = true
      return buildToolSuccess('delete', result)
    }
    result.removedTimelineClips = collectTimelineRefs({
      directories: [],
      assets: subtree.assets,
    }).length
    await store.removeAsset(entry.asset.id)
    assertCurrent(context)
    return buildToolSuccess('delete', result)
  }

  const directory = entry.directory
  const isEmpty = subtree.directories.length === 1 && subtree.assets.length === 0
  if (isEmpty) {
    await store.deleteEmptyDirectoryWithHistory(directory.id)
    assertCurrent(context)
    result.undoable = true
    result.deletedDirectories = 1
    return buildToolSuccess('delete', result)
  }

  if (!recursive) {
    throw new LibraryToolError('directory_not_empty', '文件夹非空，删除需显式 recursive=true。', {
      path: entry.path,
      assets: subtree.assets.length,
      directories: subtree.directories.length,
    })
  }

  const removedMediaRefs = collectTimelineRefs({
    directories: subtree.directories.filter((directory) => !isCustomEffectDirectory(directory)),
    assets: subtree.assets,
  }).length
  const removed = await store.deleteDirectory(directory.id)
  assertCurrent(context)
  if (!removed.success) {
    throw new LibraryToolError('persistence_failed', removed.error || '删除文件夹失败。')
  }
  result.deletedAssets = removed.deletedMediaIds.length
  result.removedTimelineClips = removedMediaRefs
  if (effectPackageDeleted) {
    result.warning = '已删除效果包目录；引用它的效果片段不会自动清理，可能需要手动移除。'
  }
  return buildToolSuccess('delete', result)
}

export async function executeLibraryStructure(
  tool: 'mkdir' | 'rename' | 'move' | 'delete',
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    assertCurrent(context)
    if (tool === 'mkdir') return await executeMkdir(args, context)
    if (tool === 'rename') return await executeRename(args, context)
    if (tool === 'move') return await executeMove(args, context)
    return await executeDelete(args, context)
  } catch (error) {
    return buildLibraryToolFailure(tool, error)
  }
}

export const mkdirTool: ToolDefinition = {
  name: 'mkdir',
  execute: (args, context) => executeLibraryStructure('mkdir', args, context),
} as ToolDefinition

export const renameTool: ToolDefinition = {
  name: 'rename',
  execute: (args, context) => executeLibraryStructure('rename', args, context),
} as ToolDefinition

export const moveTool: ToolDefinition = {
  name: 'move',
  execute: (args, context) => executeLibraryStructure('move', args, context),
} as ToolDefinition

export const deleteTool: ToolDefinition = {
  name: 'delete',
  execute: (args, context) => executeLibraryStructure('delete', args, context),
} as ToolDefinition

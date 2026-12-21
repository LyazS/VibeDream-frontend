import { inspectMedia } from '../asset/files/probe'
import { skipScannedEntry } from './scanPolicy'
import type { useUnifiedStore } from '@/core/unifiedStore'
import { BunnyProcessor, disposeBunnyObjects } from '@/core/bunnyUtils/BunnyProcessor'
import {
  createLinkedFileSource,
  splitLinkedRelativePath,
  type LinkedFileRecord,
} from '@/core/datasource/providers/linked-file/LinkedFileSource'
import {
  getLinkedHandle,
  registerLinkedHandle,
  withLinkedProjectLock,
  type LinkedHandle,
} from '@/core/datasource/providers/linked-file/LinkedMediaBindings'
import {
  assertExternalEntry,
  isManagedEntry,
} from '@/core/datasource/providers/linked-file/LinkedMediaReader'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { assetPersistenceService } from '@/core/asset/persistence'
import { AssetImportError, createAssetFileInput } from '@/core/asset/registry'
import { assetRegistry } from '@/core/asset/registryInstance'
import {
  getMediaFormatCategory,
  type MediaFormatCategory,
} from '@/core/asset/definitions/mediaFormats'
import { createUnifiedMediaItemData } from '@/core/mediaitem/types'
import { allocateCopyName, allocateDirectoryCopyName } from '@/core/directory/libraryName'
import { withLibraryNameReservation } from '@/core/directory/libraryLock'
import { hashFile } from '@/core/utils/hashFile'
import { generateMediaId } from '@/core/utils/idGenerator'
import { manualImportMode } from './manualImportPolicy'

type LibraryImportStore = Pick<
  ReturnType<typeof useUnifiedStore>,
  | 'projectId'
  | 'getDirectory'
  | 'getSiblingItemNames'
  | 'createDirectory'
  | 'saveCurrentProject'
  | 'addAsset'
>
interface Candidate {
  handle: FileSystemFileHandle
  root: LinkedHandle
  rootId: string
  path: string[]
}

type AcceptedCandidate = {
  entry: Candidate
  file: File
} & (
  | { mode: 'copy' }
  | { mode: 'link'; mediaType: MediaFormatCategory; formatId: string; extension: string }
)

export interface LibraryImportProgress {
  phase: 'discovering' | 'screening' | 'processing'
  current: number
  total: number
}

interface LibraryImportOptions {
  /** Stop admitting work but let the current files commit. */
  stop: AbortSignal
  /** The owning library session is gone. Abort hashes and prevent further writes. */
  signal: AbortSignal
  onProgress: (progress: LibraryImportProgress) => void
}

interface ImportProblem {
  path: string
  message?: string
  reason:
    | 'unsupported'
    | 'directory-only-media'
    | 'invalid'
    | 'protected'
    | 'unreadable-directory'
    | 'unreadable-file'
    | 'failed'
}

const processor = new BunnyProcessor()

async function forEachConcurrent<T>(
  items: readonly T[],
  stop: () => boolean,
  run: (item: T) => Promise<void>,
) {
  let next = 0
  async function worker() {
    while (next < items.length && !stop()) await run(items[next++]!)
  }
  await Promise.all([worker(), worker()])
  return next
}

export async function importLibraryAssets(
  store: LibraryImportStore,
  roots: LinkedHandle[],
  targetDirectoryId: string,
  { stop, signal, onProgress }: LibraryImportOptions,
) {
  const context = assetPersistenceService.captureContext()
  const { projectId, workspaceKey } = context
  if (!workspaceKey) throw new Error('工作区不可用')
  const scope = { projectId, workspaceKey }
  const assertActive = () => {
    signal.throwIfAborted()
    context.assertActive?.()
    if (store.projectId !== projectId) throw new Error('工程已切换')
    if (!store.getDirectory(targetDirectoryId)) throw new Error('目标素材目录已删除')
  }
  async function assertProjectExists() {
    assertActive()
    const path = fileSystemService.paths.getProjectPath(projectId)
    if (!(await fileSystemService.directoryExists(path))) throw new Error('工程已删除')
  }
  const stopped = () => stop.aborted || signal.aborted
  assertActive()
  onProgress({ phase: 'discovering', current: 0, total: 0 })
  const managed = await fileSystemService.getManagedProjectsRoot()
  const problems: ImportProblem[] = []
  const candidates: Candidate[] = []
  let discovered = 0

  async function discover(
    handle: LinkedHandle,
    root: LinkedHandle,
    rootId: string,
    path: string[],
  ) {
    if (stopped()) return
    assertActive()
    onProgress({ phase: 'discovering', current: ++discovered, total: 0 })
    let protectedEntry: boolean
    try {
      protectedEntry = await isManagedEntry(managed, handle)
    } catch (error) {
      problems.push({
        path: path.join('/'),
        reason: handle.kind === 'file' ? 'unreadable-file' : 'unreadable-directory',
        message: describe(error),
      })
      return
    }
    if (protectedEntry || (root.kind === 'directory' && skipScannedEntry(handle.name))) {
      problems.push({ path: path.join('/'), reason: 'protected' })
      return
    }
    if (handle.kind === 'file') {
      candidates.push({ handle, root, rootId, path })
      return
    }
    try {
      for await (const [name, child] of handle.entries()) {
        if (stopped()) break
        await discover(child, root, rootId, [...path, name])
      }
    } catch (error) {
      if (!stopped())
        problems.push({
          path: path.join('/'),
          reason: 'unreadable-directory',
          message: describe(error),
        })
    }
  }

  for (const root of roots) {
    await discover(root, root, crypto.randomUUID(), [root.name])
    if (stopped()) break
  }

  // getFile obtains a snapshot and its metadata. Byte reads and decode use the same snapshot.
  const accepted: AcceptedCandidate[] = []
  let screened = 0
  onProgress({ phase: 'screening', current: 0, total: candidates.length })
  const attempted = await forEachConcurrent(candidates, stopped, async (entry) => {
    const path = entry.path.join('/')
    try {
      const name = entry.handle.name
      const mode = manualImportMode(name, entry.root.kind)
      if (!mode) {
        problems.push({
          path,
          reason: entry.root.kind === 'directory' ? 'directory-only-media' : 'unsupported',
        })
        return
      }
      const file = await entry.handle.getFile().catch((error) => {
        problems.push({ path, reason: 'unreadable-file', message: describe(error) })
      })
      if (!file) return
      // 文件选择后可能被外部重命名，不能按过期的扩展名切换存储方式。
      if (file.name !== name) {
        problems.push({ path, reason: 'invalid' })
        return
      }
      if (mode === 'copy') {
        // 托管文件由持久化服务在写入前校验，避免重复解析字体和 LUT。
        accepted.push({ entry, file, mode })
        return
      }
      const resolved = await assetRegistry.resolveAndValidateFile({
        ...createAssetFileInput(file, 'media'),
        signal,
      })
      const mediaType = getMediaFormatCategory(resolved.format.id)
      if (resolved.family.family !== 'media' || !mediaType) {
        throw new AssetImportError('unsupported_format', '文件不是媒体格式')
      }
      accepted.push({
        mode,
        entry,
        file,
        mediaType,
        formatId: resolved.format.id,
        extension: resolved.format.extensions[0]!,
      })
    } catch (error) {
      problems.push({ path, reason: 'invalid', message: describe(error) })
    } finally {
      onProgress({ phase: 'screening', current: ++screened, total: candidates.length })
    }
  })

  accepted.sort((left, right) => {
    const rootOrder = left.entry.rootId.localeCompare(right.entry.rootId)
    return rootOrder || left.entry.path.join('/').localeCompare(right.entry.path.join('/'))
  })
  const directoryIds = new Map<string, string>()

  let completed = 0
  let succeeded = 0
  onProgress({ phase: 'processing', current: 0, total: accepted.length })
  const started = await forEachConcurrent(accepted, stopped, async (candidate) => {
    const { entry, file } = candidate
    try {
      assertActive()
      if (candidate.mode === 'copy') {
        await assertProjectExists()
        await assertExternalEntry(await fileSystemService.getManagedProjectsRoot(), entry.handle)
        assertActive()
        await assetPersistenceService.importFile({
          file,
          projectId,
          targetDirectoryId,
          signal,
          beforeCommit: assertActive,
        })
      } else {
        await linkMedia(candidate)
      }
      succeeded++
    } catch (error) {
      problems.push({
        path: entry.path.join('/'),
        reason: error instanceof AssetImportError ? 'invalid' : 'failed',
        message: describe(error),
      })
    } finally {
      onProgress({ phase: 'processing', current: ++completed, total: accepted.length })
    }
  })

  async function linkMedia(candidate: Extract<AcceptedCandidate, { mode: 'link' }>) {
    const { entry, file, mediaType, formatId, extension } = candidate
    const directoryLink = entry.root.kind === 'directory'
    const relativePath = entry.path.slice(1).join('/')
    if (directoryLink) splitLinkedRelativePath(relativePath)
    const identity = {
      type: 'linked-file' as const,
      handleId: entry.rootId,
      size: file.size,
      contentSha256: await hashFile(file, signal),
    }
    const record: LinkedFileRecord = directoryLink
      ? { ...identity, handleKind: 'directory', relativePath }
      : { ...identity, handleKind: 'file' }
    const source = createLinkedFileSource(record)
    const item = createUnifiedMediaItemData(generateMediaId(), file.name, source, {
      ext: extension,
      format: formatId,
      mimeType: file.type,
      byteLength: file.size,
      parentDirectoryId: targetDirectoryId,
      mediaType,
    })
    item.metadata = {
      info: await inspectMedia(
        { ...createAssetFileInput(file, 'media'), signal },
        formatId.slice(6),
        mediaType,
      ),
    }
    try {
      const decoded = await processor.processMedia(item, file)
      item.duration = Number(decoded.durationN)
      item.mediaStatus = 'ready'
      item.source.progress = 100

      await withLinkedProjectLock(scope, async () => {
        await assertProjectExists()
        assertActive()
        const managedRoot = await fileSystemService.getManagedProjectsRoot()
        await assertExternalEntry(managedRoot, entry.root)
        if (entry.root !== entry.handle) await assertExternalEntry(managedRoot, entry.handle)
        assertActive()
        item.parentDirectoryId = ensureDirectories(entry)
        item.name = allocateCopyName(
          file.name,
          new Set(store.getSiblingItemNames(item.parentDirectoryId)),
        )
        await withLibraryNameReservation(projectId, item.parentDirectoryId, item.name, async () => {
          // Always await the directory snapshot, including when a preceding attempt failed to save it.
          await store.saveCurrentProject({ directoryChanged: true })
          assertActive()
          if (!(await getLinkedHandle(scope, entry.rootId))) {
            assertActive()
            await registerLinkedHandle(scope, entry.rootId, entry.root)
          }
          const assertCommitActive = () => {
            assertActive()
            if (!store.getDirectory(item.parentDirectoryId)) throw new Error('素材目录已删除')
          }
          const persisted = await assetPersistenceService.saveMeta(
            item,
            { ...context, assertActive: assertCommitActive },
            { source, initial: true },
          )
          if (!persisted) {
            await assetPersistenceService.reconcileLinkedHandles(scope, context).catch(() => {})
            throw new Error('链接素材记录保存失败')
          }
          await assertProjectExists()
          assertActive()
          if (!store.getDirectory(item.parentDirectoryId)) {
            const metaPath = fileSystemService.paths.getAssetMetaPath(projectId, item.id)
            if (await fileSystemService.fileExists(metaPath)) {
              await fileSystemService.deleteFile(metaPath, { workspaceKey, assertActive })
            }
            await assetPersistenceService.reconcileLinkedHandles(scope, context).catch(() => {})
            throw new Error('素材目录已删除')
          }
          store.addAsset(item)
        })
      })
    } catch (error) {
      await disposeBunnyObjects(item.runtime.bunny).catch(() => {})
      throw error
    }
  }

  function ensureDirectories(entry: Candidate) {
    let parentId = targetDirectoryId
    const path: string[] = []
    for (const name of entry.path.slice(0, -1)) {
      path.push(name)
      const key = JSON.stringify([entry.rootId, ...path])
      const existing = directoryIds.get(key)
      if (existing && store.getDirectory(existing)) {
        parentId = existing
        continue
      }
      const allocatedName = allocateDirectoryCopyName(
        name,
        new Set(store.getSiblingItemNames(parentId)),
      )
      const result = store.createDirectory(allocatedName, parentId)
      if (!result.success) throw new Error(result.error)
      parentId = result.directory.id
      directoryIds.set(key, parentId)
    }
    return parentId
  }

  return {
    succeeded,
    problems,
    notStarted: candidates.length - attempted + accepted.length - started,
  }
}

function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

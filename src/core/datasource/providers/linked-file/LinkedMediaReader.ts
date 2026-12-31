import { abortable } from '@/core/utils/abortable'
import { MediaStatusManager } from '@/core/datasource/services/MediaStatusService'
import { markRaw } from 'vue'
import { createAssetFileInput } from '@/core/asset/registry'
import { assetRegistry } from '@/core/asset/registryInstance'
import { getMediaFormatCategory } from '@/core/asset/definitions/mediaFormats'
import { hashFile } from '@/core/utils/hashFile'
import type { MediaTypeOrUnknown, UnifiedMediaItemData } from '@/core/mediaitem/types'
import { getLinkedHandle, type LinkedHandle, type LinkedProjectScope } from './LinkedMediaBindings'
import {
  splitLinkedRelativePath,
  type LinkedFileRecord,
  type LinkedMediaIssue,
} from './LinkedFileSource'

export const LINKED_MEDIA_MESSAGES: Record<LinkedMediaIssue, string> = {
  permission: '需要授权',
  unbound: '需要重新链接',
  missing: '原件缺失',
  changed: '原件已变化',
  protected: '工程托管目录中的文件和目录不能作为链接来源',
  unreadable: '无法读取原件',
  damaged: '链接素材记录损坏',
}

export class LinkedMediaError extends Error {
  constructor(
    readonly issue: LinkedMediaIssue,
    readonly originalError?: unknown,
  ) {
    super(LINKED_MEDIA_MESSAGES[issue])
    this.name = 'LinkedMediaError'
  }
}

export function toLinkedMediaError(error: unknown): LinkedMediaError {
  if (error instanceof LinkedMediaError) return error
  if (error instanceof Error) {
    if (error.name === 'NotFoundError' || error.name === 'TypeMismatchError') {
      return new LinkedMediaError('missing', error)
    }
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return new LinkedMediaError('permission', error)
    }
  }
  return new LinkedMediaError('unreadable', error)
}

export async function isManagedEntry(root: FileSystemDirectoryHandle | null, entry: LinkedHandle) {
  return root !== null && (await root.resolve(entry)) !== null
}

export async function assertExternalEntry(
  root: FileSystemDirectoryHandle | null,
  entry: LinkedHandle,
) {
  if (await isManagedEntry(root, entry)) throw new LinkedMediaError('protected')
}

export async function resolveLinkedFile(
  root: FileSystemDirectoryHandle,
  relativePath: string,
  signal?: AbortSignal,
) {
  const parts = splitLinkedRelativePath(relativePath)
  const name = parts.pop()!
  let directory = root
  for (const part of parts) {
    signal?.throwIfAborted()
    directory = await abortable(directory.getDirectoryHandle(part), signal)
  }
  signal?.throwIfAborted()
  return abortable(directory.getFileHandle(name), signal)
}

export async function verifyLinkedContent(
  record: LinkedFileRecord,
  file: File,
  signal?: AbortSignal,
  mediaType?: MediaTypeOrUnknown,
) {
  signal?.throwIfAborted()
  if (mediaType !== undefined) {
    try {
      const resolved = await assetRegistry.resolveAndValidateFile({
        ...createAssetFileInput(file, 'media'),
        signal,
      })
      if (
        resolved.family.family !== 'media' ||
        !mediaType ||
        getMediaFormatCategory(resolved.format.id) !== mediaType
      ) {
        throw new LinkedMediaError('changed')
      }
    } catch {
      signal?.throwIfAborted()
      throw new LinkedMediaError('changed')
    }
  }
  if (file.size !== record.size) throw new LinkedMediaError('changed')
  if ((await hashFile(file, signal)) !== record.contentSha256) throw new LinkedMediaError('changed')
}

/** 重链接只更新原件的访问绑定。先前的读取可以完成，但不能再改动新绑定的状态。 */
export function linkedBinding(media: UnifiedMediaItemData, handleId: string | undefined) {
  const source = media.source
  return source.type === 'linked-file' && source.record?.handleId === handleId ? source : undefined
}

/** A restore or recovery batch queries each original handle's permission once. */
export function createLinkedMediaReader(
  scope: LinkedProjectScope,
  workspace: {
    readonly workspaceKey: string | null
    getManagedProjectsRoot(): Promise<FileSystemDirectoryHandle | null>
  },
) {
  const checks = new Map<
    string,
    {
      handle: ReturnType<typeof getLinkedHandle>
      permission?: Promise<PermissionState>
    }
  >()
  let managedRoot: Promise<FileSystemDirectoryHandle | null> | undefined

  async function read(media: UnifiedMediaItemData, signal?: AbortSignal): Promise<File> {
    signal?.throwIfAborted()
    if (media.source.type !== 'linked-file') throw new Error('素材不是链接来源')
    const { record } = media.source
    if (!record) throw new LinkedMediaError('damaged')
    const { handleId } = record
    const check = () => {
      signal?.throwIfAborted()
      if (workspace.workspaceKey !== scope.workspaceKey) throw new Error('工作区已切换')
    }
    const setPermissionHandle = (handle?: LinkedHandle) => {
      check()
      const binding = linkedBinding(media, handleId)
      if (!binding) return
      if (handle) binding.permissionHandle = markRaw(handle)
      else delete binding.permissionHandle
    }
    let externalHandle: LinkedHandle | undefined
    try {
      check()
      // 同一恢复批次共享句柄和授权查询。取消一个订阅不改变其余读取的结果。
      let pending = checks.get(handleId)
      if (!pending) {
        pending = { handle: getLinkedHandle(scope, handleId) }
        checks.set(handleId, pending)
      }
      const handle = await abortable(pending.handle, signal)
      if (!handle) {
        setPermissionHandle()
        throw new LinkedMediaError('unbound')
      }
      check()
      const permission = await abortable(
        (pending.permission ??= handle.queryPermission({ mode: 'read' })),
        signal,
      )
      check()
      const guardRoot = await abortable(
        (managedRoot ??= workspace.getManagedProjectsRoot()),
        signal,
      )
      check()
      await abortable(assertExternalEntry(guardRoot, handle), signal)
      check()
      externalHandle = handle
      if (permission !== 'granted') throw new LinkedMediaError('permission')
      let fileHandle: FileSystemFileHandle
      if (handle.kind === 'directory' && record.handleKind === 'directory') {
        fileHandle = await resolveLinkedFile(handle, record.relativePath, signal)
        check()
        await abortable(assertExternalEntry(guardRoot, fileHandle), signal)
      } else if (handle.kind === 'file' && record.handleKind === 'file') {
        fileHandle = handle
      } else {
        throw new LinkedMediaError('damaged')
      }
      check()
      const file = await abortable(fileHandle.getFile(), signal)
      if (file.size !== record.size) throw new LinkedMediaError('changed')
      setPermissionHandle(handle)
      return file
    } catch (error) {
      signal?.throwIfAborted()
      const failure = toLinkedMediaError(error)
      // 权限可能在查询后、取子目录或读文件时失效。只发布已通过外部路径校验的当前句柄。
      if (failure.issue === 'permission' && externalHandle) setPermissionHandle(externalHandle)
      throw failure
    }
  }

  return { read }
}

export function setLinkedMediaIssue(
  media: UnifiedMediaItemData,
  error: unknown,
  handleId?: string,
) {
  if (media.source.type !== 'linked-file') return
  if (handleId !== undefined && !linkedBinding(media, handleId)) return
  const failure = toLinkedMediaError(error)
  media.source.issue = failure.issue
  media.source.errorMessage = failure.message
  delete media.source.checkedFile
  new MediaStatusManager().transitionTo(media, 'missing')
}

export function markLinkedMediaReadable(media: UnifiedMediaItemData, file: File) {
  if (media.source.type !== 'linked-file') return
  media.source.checkedFile = file
  delete media.source.issue
  delete media.source.errorMessage
  const status = new MediaStatusManager()
  if (media.mediaStatus === 'ready') status.transitionTo(media, 'pending')
  else if (media.mediaStatus !== 'pending') status.resetStatus(media)
}

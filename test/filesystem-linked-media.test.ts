import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { indexedDBService } from '@/core/storage/IndexedDBService'
import {
  createLinkedFileSource,
  isLinkedFileRecord,
  splitLinkedRelativePath,
} from '@/core/datasource/providers/linked-file/LinkedFileSource'
import { hashFile } from '@/core/utils/hashFile'
import * as bindings from '@/core/datasource/providers/linked-file/LinkedMediaBindings'
import {
  createLinkedMediaReader,
  setLinkedMediaIssue,
} from '@/core/datasource/providers/linked-file/LinkedMediaReader'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'

vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))

const { clearLinkedHandles, getLinkedHandle, pruneLinkedHandles, registerLinkedHandle } = bindings
const scope = { workspaceKey: 'workspace-1', projectId: 'project-1' }
const handle = { kind: 'directory', name: 'folder' } as FileSystemDirectoryHandle

beforeEach(() => {
  indexedDBService.close()
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
})

describe('linked media bindings', () => {
  it('only prunes bindings of the specific workspace and project', async () => {
    const otherWorkspace = { ...scope, workspaceKey: 'workspace-2' }
    const otherProject = { ...scope, projectId: 'project-2' }
    for (const current of [scope, otherProject, otherWorkspace]) {
      await registerLinkedHandle(current, 'root', handle)
    }
    await registerLinkedHandle(scope, 'orphan', handle)
    await pruneLinkedHandles(scope, new Set(['root']))
    expect(await getLinkedHandle(scope, 'orphan')).toBeUndefined()
    expect(await getLinkedHandle(scope, 'root')).toEqual(handle)
    await clearLinkedHandles(scope)
    expect(await getLinkedHandle(scope, 'root')).toBeUndefined()
    expect(await getLinkedHandle(otherProject, 'root')).toEqual(handle)
    expect(await getLinkedHandle(otherWorkspace, 'root')).toEqual(handle)
  })

  it('does not resolve a write request that succeeded before an aborted transaction', async () => {
    let requestSucceeded = false
    await expect(
      indexedDBService.transaction('linkedMediaHandles', 'readwrite', (store) => {
        const request = store.put(handle, 'aborted')
        request.addEventListener('success', () => {
          requestSucceeded = true
          store.transaction.abort()
        })
        return request
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(requestSucceeded).toBe(true)
    expect(
      await indexedDBService.transaction('linkedMediaHandles', 'readonly', (store) =>
        store.get('aborted'),
      ),
    ).toBeUndefined()
  })
})

describe('linked media identity', () => {
  it('rejects traversal, separators with empty segments and a missing digest', () => {
    const record = {
      type: 'linked-file',
      handleKind: 'directory',
      relativePath: '卡1/red.webm',
      handleId: 'id',
      size: 1164,
      contentSha256: 'a'.repeat(64),
    }
    expect(isLinkedFileRecord(record)).toBe(true)
    expect(splitLinkedRelativePath(record.relativePath)).toEqual(['卡1', 'red.webm'])
    for (const relativePath of [
      '/red.webm',
      '卡1//red.webm',
      './red.webm',
      '../red.webm',
      '卡1/',
    ]) {
      expect(isLinkedFileRecord({ ...record, relativePath })).toBe(false)
    }
    expect(isLinkedFileRecord({ ...record, contentSha256: undefined })).toBe(false)
  })

  it('hashes a blob without a stream correctly across chunk boundaries', async () => {
    const bytes = Buffer.alloc(4 * 1024 * 1024 + 11, 0xf6)
    const file = new Blob([bytes])
    Object.defineProperty(file, 'stream', { value: undefined })
    expect(await hashFile(file)).toBe(createHash('sha256').update(bytes).digest('hex'))
  })

  it('cancels an in-flight streaming hash', async () => {
    const controller = new AbortController()
    const cancelled = vi.fn()
    const stream = new ReadableStream({ cancel: cancelled })
    const file = new Blob()
    Object.defineProperty(file, 'stream', { value: () => stream })
    const hashed = hashFile(file, controller.signal)
    controller.abort()
    await expect(hashed).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelled).toHaveBeenCalledOnce()
  })
})

it.each(['permission', 'directory'] as const)(
  'stops an external SVG read during %s without changing its original permission handle',
  async (phase) => {
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const controller = new AbortController()
    const file = new File(['svg'], 'source.svg')
    const open = vi.fn(async () => ({ getFile: async () => file }))
    const folder = {
      kind: 'directory',
      async queryPermission() {
        if (phase === 'permission') {
          entered.resolve()
          await gate.promise
        }
        return 'granted'
      },
      async getDirectoryHandle() {
        if (phase === 'directory') {
          entered.resolve()
          await gate.promise
        }
        return { getFileHandle: open }
      },
    } as unknown as FileSystemDirectoryHandle
    const source = createLinkedFileSource({
      type: 'linked-file',
      handleKind: 'directory',
      relativePath: 'nested/source.svg',
      handleId: 'folder',
      size: file.size,
      contentSha256: 'a'.repeat(64),
    })
    source.permissionHandle = handle
    const item = { source } as UnifiedMediaItemData
    const lookup = vi.spyOn(bindings, 'getLinkedHandle').mockResolvedValue(folder)
    const reader = createLinkedMediaReader(scope, {
      workspaceKey: scope.workspaceKey,
      getManagedProjectsRoot: async () => null,
    })
    try {
      const read = reader.read(item, controller.signal)
      await entered.promise
      controller.abort()
      await expect(read).rejects.toBe(controller.signal.reason)
      gate.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(source.permissionHandle).toBe(handle)
      expect(open).not.toHaveBeenCalled()
      expect(await reader.read(item)).toBe(file)
      expect(source.permissionHandle).toBe(folder)
      expect(lookup).toHaveBeenCalledOnce()
    } finally {
      gate.resolve()
      lookup.mockRestore()
    }
  },
)

it.each(['file', 'directory', 'cancel', 'refreshed', 'relinked', 'protected'] as const)(
  'publishes only a current external handle if access changes after the permission query (%s)',
  async (phase) => {
    const controller = new AbortController()
    const source = createLinkedFileSource({
      type: 'linked-file',
      handleKind: phase === 'directory' ? 'directory' : 'file',
      relativePath: phase === 'directory' ? 'child/image.png' : 'image.png',
      handleId: 'original',
      size: 100,
      contentSha256: 'a'.repeat(64),
    })
    const item = { source, mediaStatus: 'ready' } as UnifiedMediaItemData
    const denied = vi.fn(async () => {
      if (phase === 'cancel') controller.abort()
      if (phase === 'refreshed') item.source = createLinkedFileSource({ ...source.record! })
      if (phase === 'relinked') {
        item.source = createLinkedFileSource({ ...source.record!, handleId: 'new' })
        item.source.permissionHandle = handle
      }
      throw new DOMException('access revoked', 'NotAllowedError')
    })
    const external = {
      kind: phase === 'directory' ? 'directory' : 'file',
      queryPermission: async () => 'granted',
      getFile: denied,
      getDirectoryHandle: denied,
    } as unknown as bindings.LinkedHandle
    const query = vi.spyOn(bindings, 'getLinkedHandle').mockResolvedValue(external)
    const reader = createLinkedMediaReader(scope, {
      workspaceKey: scope.workspaceKey,
      getManagedProjectsRoot: async () =>
        phase === 'protected'
          ? ({ resolve: async () => [] } as unknown as FileSystemDirectoryHandle)
          : null,
    })
    try {
      const reading = reader.read(item, controller.signal)
      if (phase === 'cancel') await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
      else
        await expect(reading).rejects.toMatchObject({
          issue: phase === 'protected' ? 'protected' : 'permission',
        })
      if (item.source.type !== 'linked-file') throw Error('Expected linked media')
      if (phase === 'relinked') {
        setLinkedMediaIssue(item, await reading.catch((error) => error), 'original')
        expect(item.source.permissionHandle).toBe(handle)
        expect(item.source.issue).toBeUndefined()
        expect(item.mediaStatus).toBe('ready')
      } else {
        expect(item.source.permissionHandle).toBe(
          phase === 'protected' || phase === 'cancel' ? undefined : external,
        )
      }
      expect(denied).toHaveBeenCalledTimes(phase === 'protected' ? 0 : 1)
    } finally {
      query.mockRestore()
    }
  },
)

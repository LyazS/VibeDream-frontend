import { describe, expect, it, vi } from 'vitest'
import { executeDirectoryImportPlan } from '../src/core/media-import/DirectoryImportExecutor'
import {
  isLibraryNameReserved,
  withLibraryNameReservation,
} from '../src/core/directory/libraryLock'
import type { DirectoryImportOperations, DirectoryImportPlan } from '../src/core/media-import/types'
import type { VirtualDirectory } from '../src/core/directory/types'

// 只用到 getDirectoryPlanKey；避免经由 Asset Registry 拉起文件系统适配器（node 环境无 window）。
vi.mock('../src/core/asset/registryInstance', () => ({ assetRegistry: {} }))

function directory(id: string, name: string, parentId: string | null): VirtualDirectory {
  return {
    type: 'folder',
    id,
    name,
    parentId,
    createdAt: '2026-01-01T00:00:00.000Z',
    childDirIds: [],
  }
}

describe('directory media import names', () => {
  it('keeps a pending library name reserved until the async commit finishes', async () => {
    const commit = withLibraryNameReservation('p1', 'root', 'clip.mp4', async () => {
      expect(isLibraryNameReserved('p1', 'root', 'CLIP.MP4')).toBe(true)
      await Promise.resolve()
      expect(isLibraryNameReserved('p1', 'root', 'clip.mp4')).toBe(true)
    })

    expect(isLibraryNameReserved('p1', 'root', 'clip.mp4')).toBe(true)
    await commit
    expect(isLibraryNameReserved('p1', 'root', 'clip.mp4')).toBe(false)
  })

  it('allocates unique names for repeated files and folder collisions', async () => {
    const root = directory('root', '素材库', null)
    const createdDirectories: string[] = []
    const importedNames: string[] = []
    const operations: DirectoryImportOperations = {
      getDirectory: (id) => (id === root.id ? root : undefined),
      getAllDirectories: () => [root],
      getSiblingItemNames: (parentId) => (parentId === root.id ? ['shots', 'clip.mp4'] : []),
      withLibraryLock: async (run) => await run(),
      createDirectory: (name, parentDirectoryId) => {
        const created = directory(`dir_${createdDirectories.length}`, name, parentDirectoryId)
        createdDirectories.push(name)
        return { success: true, directory: created }
      },
      importMedia: async (_file, _parentDirectoryId, allocatedName) => {
        importedNames.push(allocatedName ?? '')
      },
    }
    const file = { name: 'clip.mp4' } as File
    const plan: DirectoryImportPlan = {
      directories: [{ sourceId: 'root', relativePath: ['shots'] }],
      files: [
        { sourceId: 'root', file, relativePath: ['clip.mp4'], mediaType: 'video' },
        { sourceId: 'root', file, relativePath: ['clip.mp4'], mediaType: 'video' },
      ],
      skipped: [],
    }

    const summary = await executeDirectoryImportPlan(plan, root.id, operations, { concurrency: 2 })

    expect(summary.queued).toBe(2)
    expect(createdDirectories).toEqual(['shots (2)'])
    expect(importedNames.sort()).toEqual(['clip (2).mp4', 'clip (3).mp4'])
  })
})

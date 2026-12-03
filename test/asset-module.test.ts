import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createAssetModule } from '@/core/modules/AssetModule'
import type { ModuleRegistry } from '@/core/modules/ModuleRegistry'
import type { UnifiedLibraryAssetData } from '@/core/asset/types'
import { createTextLibraryAssetData } from '@/core/text-assets/types'

const mocks = vi.hoisted(() => ({
  saveMetaFile: vi.fn(async () => true),
  deleteAssetFiles: vi.fn(async () => ({
    success: true,
    deletedMedia: true,
    deletedMeta: true,
  })),
  bindAsset: vi.fn(),
}))

vi.mock('@/core/managers/media/globalMetaFileManager', () => ({
  globalMetaFileManager: {
    bindAsset: mocks.bindAsset,
    contextForAsset: () => ({ projectId: 'p1', workspaceKey: null }),
    captureContext: () => ({ projectId: 'p1', workspaceKey: null }),
    currentProjectId: 'p1',
    saveMetaFile: mocks.saveMetaFile,
    deleteAssetFiles: mocks.deleteAssetFiles,
  },
}))

function createMediaAsset(id: string, name: string, parentDirectoryId = 'dir_root') {
  return {
    id,
    assetKind: 'media',
    name,
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
    parentDirectoryId,
    mediaType: 'video',
    mediaStatus: 'ready',
    source: { type: 'user-selected' },
    runtime: {},
  } as unknown as UnifiedLibraryAssetData
}

function createModule() {
  return createAssetModule({} as ModuleRegistry)
}

beforeEach(() => {
  mocks.saveMetaFile.mockReset().mockResolvedValue(true)
  mocks.deleteAssetFiles.mockReset().mockResolvedValue({
    success: true,
    deletedMedia: true,
    deletedMeta: true,
  })
  mocks.bindAsset.mockReset()
})

describe('AssetModule unified lifecycle', () => {
  it('registers media and text assets in one collection and filters by kind', () => {
    const module = createModule()
    const media = createMediaAsset('media_1', '镜头.mp4')
    const text = createTextLibraryAssetData('text_1', 'notes.md', '.md', 'dir_root')

    module.addAsset(media)
    module.addAsset(text)

    expect(module.getAllAssets()).toEqual([media, text])
    expect(module.getAsset('media_1')).toEqual(media)
    expect(module.getAsset('text_1')).toEqual(text)
    expect(module.getAssetsByKind('media')).toEqual([media])
    expect(module.getAssetsByKind('text')).toEqual([text])
    expect(mocks.bindAsset).toHaveBeenCalledTimes(2)
  })

  it('rejects a duplicate name across media and text in the same directory', () => {
    const module = createModule()
    module.addAsset(createMediaAsset('media_1', '场景.json'))
    module.addAsset(createTextLibraryAssetData('text_1', 'notes.md', '.md', 'dir_root'))

    expect(module.updateAssetName('text_1', '场景.json')).toMatchObject({
      ok: false,
      code: 'duplicate_name',
    })
    expect(module.getAsset('text_1')?.name).toBe('notes.md')
  })

  it('normalizes and persists text names through the registered kind handler', async () => {
    const module = createModule()
    const text = createTextLibraryAssetData('text_1', 'notes.md', '.md', 'dir_root')
    module.addAsset(text)
    module.registerAssetKindHandler('text', {
      normalizeName: (_asset, input) => ({ ok: true, normalizedName: `${input}.md` }),
    })

    await expect(module.renameAsset('text_1', 'renamed')).resolves.toEqual({ success: true })
    expect(text.name).toBe('renamed.md')
    expect(mocks.saveMetaFile).toHaveBeenCalledWith(text)
  })

  it('rolls back the in-memory name when Meta persistence fails', async () => {
    const module = createModule()
    module.addAsset(createMediaAsset('media_1', 'before.mp4'))
    mocks.saveMetaFile.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await expect(module.renameAsset('media_1', 'after.mp4')).resolves.toMatchObject({
      success: false,
      code: 'persistence_failed',
    })
    expect(module.getAsset('media_1')?.name).toBe('before.mp4')
  })

  it('runs lifecycle callbacks and kind cleanup before removing an asset', async () => {
    const module = createModule()
    const media = createMediaAsset('media_1', 'clip.mp4')
    const events: string[] = []
    const cleanupRuntime = vi.fn(async () => {
      events.push('cleanup')
    })

    module.registerAssetLifecycleListener({
      onAssetAdded: () => events.push('added'),
      onAssetRemoving: () => events.push('removing'),
      onAssetRemoved: () => events.push('removed'),
    })
    module.registerAssetKindHandler('media', { cleanupRuntime })
    module.addAsset(media)

    await module.removeAsset('media_1')

    expect(cleanupRuntime).toHaveBeenCalledWith(media)
    expect(mocks.deleteAssetFiles).toHaveBeenCalledWith(media, { linkedLockHeld: true })
    expect(events).toEqual(['added', 'removing', 'cleanup', 'removed'])
    expect(module.getAsset('media_1')).toBeUndefined()
  })

  it('keeps the asset and restores listeners when file deletion fails', async () => {
    const module = createModule()
    const media = createMediaAsset('media_1', 'clip.mp4')
    const failed = vi.fn()
    const cleanupRuntime = vi.fn()

    module.registerAssetLifecycleListener({ onAssetRemoveFailed: failed })
    module.registerAssetKindHandler('media', { cleanupRuntime })
    mocks.deleteAssetFiles.mockResolvedValueOnce({
      success: false,
      deletedMedia: false,
      deletedMeta: false,
      error: 'disk full',
    })
    module.addAsset(media)

    await expect(module.removeAsset('media_1')).rejects.toThrow('disk full')
    expect(module.getAsset('media_1')).toEqual(media)
    expect(failed).toHaveBeenCalledTimes(1)
    expect(failed.mock.calls[0]![0]).toEqual(media)
    expect(cleanupRuntime).not.toHaveBeenCalled()
  })
})

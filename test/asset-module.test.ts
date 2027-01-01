import { withProjectLibraryLock } from '@/core/directory/libraryLock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createAssetModule } from '@/core/modules/AssetModule'
import type { assetPersistenceService } from '@/core/asset/persistence'
import type { ModuleRegistry } from '@/core/modules/ModuleRegistry'
import type { UnifiedLibraryAssetData } from '@/core/asset/types'
import { createTextLibraryAssetData } from '@/core/text-assets/types'

const mocks = vi.hoisted(() => ({
  saveMeta: vi.fn(async () => true),
  deleteAssetFiles: vi.fn<typeof assetPersistenceService.deleteAssetFiles>(),
  bindAsset: vi.fn(),
  configureLibrary: vi.fn(),
}))

vi.mock('@/core/asset/persistence', () => ({
  assetPersistenceService: {
    bindAsset: mocks.bindAsset,
    contextForAsset: () => ({
      projectId: 'p1',
      workspaceKey: null,
      assertActive: () => undefined,
    }),
    captureContext: () => ({
      projectId: 'p1',
      workspaceKey: null,
      assertActive: () => undefined,
    }),
    currentProjectId: 'p1',
    saveMeta: mocks.saveMeta,
    deleteAssetFiles: mocks.deleteAssetFiles,
    configureLibrary: mocks.configureLibrary,
  },
}))

function createMediaAsset(id: string, name: string, parentDirectoryId = 'dir_root') {
  return {
    id,
    family: 'media',
    format: 'media.mp4',
    name,
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
    parentDirectoryId,
    content: { storageKind: 'binary', extension: '.mp4', byteLength: 0 },
    ext: '.mp4',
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
  mocks.saveMeta.mockReset().mockResolvedValue(true)
  mocks.deleteAssetFiles.mockReset().mockResolvedValue({
    success: true,
    deletedMedia: true,
    deletedMeta: true,
  })
  mocks.bindAsset.mockReset()
  mocks.configureLibrary.mockReset()
})

describe('AssetModule unified lifecycle', () => {
  it('registers media and text assets in one collection and filters by family', () => {
    const module = createModule()
    const media = createMediaAsset('media_1', '镜头.mp4')
    const text = createTextLibraryAssetData('text_1', 'notes.md', '.md', 'dir_root')

    module.addAsset(media)
    module.addAsset(text)

    expect(module.getAllAssets()).toEqual([media, text])
    expect(module.getAsset('media_1')).toEqual(media)
    expect(module.getAsset('text_1')).toEqual(text)
    expect(module.getAssetsByFamily('media')).toEqual([media])
    expect(module.getAssetsByFamily('text')).toEqual([text])
    expect(mocks.bindAsset).toHaveBeenCalledTimes(2)
  })

  it('keeps one ordered view of assets and looks up an ID without reading other entries', async () => {
    const module = createModule()
    const first = createMediaAsset('first', 'first.mp4')
    const second = createMediaAsset('second', 'second.mp4')
    const replacement = createMediaAsset('first', 'replacement.mp4')
    module.addAsset(first)
    module.addAsset(second)
    const view = module.assets
    expect(view.value).toEqual([first, second])
    const readId = vi.fn(() => 'first')
    Object.defineProperty(first, 'id', { get: readId })
    expect(module.getAsset('second')).toBe(view.value[1])
    expect(module.getAsset('missing')).toBeUndefined()
    expect(readId).not.toHaveBeenCalled()
    module.addAsset(replacement)
    expect(view.value).toEqual([second, replacement])
    expect(module.getAsset('first')).toBe(view.value[1])
    const copy = module.getAllAssets()
    copy.pop()
    expect(module.getAllAssets()).toEqual([second, replacement])
    await module.removeAsset('second')
    expect(view.value).toEqual([replacement])
  })

  it('rejects a duplicate name across media and text in the same directory', () => {
    const module = createModule()
    module.addAsset(createMediaAsset('media_1', '场景.md'))
    module.addAsset(createTextLibraryAssetData('text_1', 'notes.md', '.md', 'dir_root'))

    expect(module.updateAssetName('text_1', '场景.md')).toMatchObject({
      ok: false,
      code: 'duplicate_name',
    })
    expect(module.getAsset('text_1')?.name).toBe('notes.md')
  })

  it('normalizes and persists text names through the registered family handler', async () => {
    const module = createModule()
    const text = createTextLibraryAssetData('text_1', 'notes.md', '.md', 'dir_root')
    module.addAsset(text)
    module.registerFamilyHandler('text', {
      normalizeName: (_asset, input) => ({ ok: true, normalizedName: `${input}.md` }),
    })

    await expect(module.renameAsset('text_1', 'renamed')).resolves.toEqual({ success: true })
    expect(text.name).toBe('renamed.md')
    expect(mocks.saveMeta).toHaveBeenCalledWith(text)
  })

  it('rolls back the in-memory name when Meta persistence fails', async () => {
    const module = createModule()
    module.addAsset(createMediaAsset('media_1', 'before.mp4'))
    mocks.saveMeta.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await expect(module.renameAsset('media_1', 'after.mp4')).resolves.toMatchObject({
      success: false,
      code: 'persistence_failed',
    })
    expect(module.getAsset('media_1')?.name).toBe('before.mp4')
  })

  it('runs lifecycle callbacks and family cleanup before removing an asset', async () => {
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
    module.registerFamilyHandler('media', { cleanupRuntime })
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
    module.registerFamilyHandler('media', { cleanupRuntime })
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

it.each(['rename', 'remove'])(
  'cancels %s while waiting for the library and leaves the next owner queued',
  async (action) => {
    const module = createModule()
    module.addAsset(createMediaAsset('a', 'one.mp4'))
    const removing = vi.fn()
    module.registerAssetLifecycleListener({ onAssetRemoving: removing })
    const scope = { projectId: 'p1', workspaceKey: null }
    const gate = Promise.withResolvers<void>(),
      entered = Promise.withResolvers<void>()
    const holder = withProjectLibraryLock(scope, async () => {
      entered.resolve()
      await gate.promise
    })
    await entered.promise
    const controller = new AbortController()
    const guard = { signal: controller.signal, beforeCommit: vi.fn() }
    try {
      const pending =
        action === 'rename'
          ? module.renameAsset('a', 'two.mp4', guard)
          : module.removeAsset('a', guard)
      controller.abort()
      await expect(pending).rejects.toBe(controller.signal.reason)
      const next = vi.fn(async () => {})
      const third = withProjectLibraryLock(scope, next)
      await Promise.resolve()
      expect(next).not.toHaveBeenCalled()
      gate.resolve()
      await third
      expect(next).toHaveBeenCalledOnce()
      expect(guard.beforeCommit).not.toHaveBeenCalled()
      expect(removing).not.toHaveBeenCalled()
      expect(mocks.deleteAssetFiles).not.toHaveBeenCalled()
      expect(mocks.saveMeta).not.toHaveBeenCalled()
      expect(module.getAsset('a')?.name).toBe('one.mp4')
    } finally {
      gate.resolve()
      await holder
    }
  },
)

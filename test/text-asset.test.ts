import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { globalMetaFileManager } from '@/core/managers/media/globalMetaFileManager'
import { MediaItemLoader } from '@/core/managers/media/MediaItemLoader'
import { createAssetModule } from '@/core/modules/AssetModule'
import { createUnifiedMediaModule } from '@/core/modules/UnifiedMediaModule'
import { createUnifiedTextAssetModule } from '@/core/modules/UnifiedTextAssetModule'
import { TextAssetRepository } from '@/core/text-assets/TextAssetRepository'
import { createTextLibraryAssetData } from '@/core/text-assets/types'
import { createUnifiedMediaItemData } from '@/core/mediaitem/types'
import { createLinkedFileSource } from '@/core/datasource/providers/linked-file/LinkedFileSource'
import { withProjectLibraryLock } from '@/core/directory/libraryLock'
import {
  formatTextByteSize,
  resolveCreateTextFileName,
  validateTextAssetFileName,
} from '@/core/text-assets/textFileDefinitions'
import { ModuleRegistry, MODULE_NAMES } from '@/core/modules/ModuleRegistry'

import { parseLibraryAssetMetaFile } from '@/core/project/metaTypes'

const memory = vi.hoisted(() => ({
  files: new Map<string, string | Blob>(),
  directories: new Set<string>(),
}))

vi.mock('@/core', async () => {
  const { createUnifiedMediaItemData } = await import('@/core/mediaitem/types')
  return {
    createUnifiedMediaItemData,
    MediaItemQueries: {},
    UnifiedMediaItemActions: {},
  }
})

vi.mock('@/core/managers/filesystem/fileSystemService', async () => {
  const { PathResolver } = await import('@/core/filesystem/core/PathResolver')
  const paths = new PathResolver()
  const read = (path: string) => {
    const content = memory.files.get(path)
    if (content === undefined) throw new Error(`File not found: ${path}`)
    return content
  }
  return {
    fileSystemService: {
      paths,
      checkPermission: vi.fn(async () => ({ hasAccess: true })),
      directoryExists: vi.fn(async (path: string) => memory.directories.has(path)),
      createDirectory: vi.fn(async (path: string) => {
        memory.directories.add(path)
      }),
      writeFile: vi.fn(async (path: string, content: string | Blob) => {
        memory.files.set(path, content)
      }),
      readFile: vi.fn(async (path: string) => {
        const content = read(path)
        return typeof content === 'string' ? content : content.text()
      }),
      fileExists: vi.fn(async (path: string) => memory.files.has(path)),
      deleteFile: vi.fn(async (path: string) => {
        memory.files.delete(path)
      }),
      listDirectory: vi.fn(async (path: string) =>
        Array.from(memory.files.keys())
          .filter((entry) => paths.dirname(entry) === path)
          .map((entry) => ({ path: entry, name: paths.basename(entry), kind: 'file' })),
      ),
    },
  }
})

const rootDirectory = {
  type: 'base',
  id: 'dir_root',
  name: 'root',
  parentId: null,
  createdAt: '2026-12-02T00:00:00.000Z',
  childDirIds: [],
}

function createHarness() {
  const registry = new ModuleRegistry()
  const assetModule = createAssetModule(registry)
  registry.register(MODULE_NAMES.ASSET, assetModule)

  const directoryModule = {
    getDirectory: (id: string) => (id === rootDirectory.id ? rootDirectory : undefined),
    validateLibraryItemName: (name: string, parentId: string, excludeId?: string) => {
      const duplicate = assetModule
        .getAllAssets()
        .find(
          (asset) =>
            asset.id !== excludeId &&
            asset.parentDirectoryId === parentId &&
            asset.name.toLowerCase() === name.toLowerCase(),
        )
      return duplicate
        ? { ok: false as const, error: '当前目录下已存在同名项目', code: 'duplicate_name' as const }
        : { ok: true as const, normalizedName: name }
    },
  }
  registry.register(MODULE_NAMES.DIRECTORY, directoryModule)

  return {
    assets: assetModule.assets.value,
    assetModule,
    directoryModule,
    module: createUnifiedTextAssetModule(registry),
  }
}

function createRealDeletionHarness() {
  const registry = new ModuleRegistry()
  registry.register(MODULE_NAMES.TIMELINE, {
    timelineItems: { value: [] },
    removeTimelineItem: vi.fn(async () => undefined),
  })

  const assetModule = createAssetModule(registry)
  registry.register(MODULE_NAMES.ASSET, assetModule)
  assetModule.setAssetNameValidator((assetId, newName) => {
    const asset = assetModule.getAsset(assetId)
    if (!asset) return { ok: false, error: '素材不存在', code: 'item_not_found' }
    return { ok: true, normalizedName: newName }
  })

  const mediaModule = createUnifiedMediaModule(registry)
  registry.register(MODULE_NAMES.MEDIA_ASSET, mediaModule)

  const directoryModule = {
    getDirectory: (id: string) => (id === rootDirectory.id ? rootDirectory : undefined),
    validateLibraryItemName: (name: string, parentId: string, excludeId?: string) => {
      const duplicate = assetModule
        .getAllAssets()
        .find(
          (asset) =>
            asset.id !== excludeId &&
            asset.parentDirectoryId === parentId &&
            asset.name.toLowerCase() === name.toLowerCase(),
        )
      return duplicate
        ? { ok: false as const, error: '当前目录下已存在同名项目', code: 'duplicate_name' as const }
        : { ok: true as const, normalizedName: name }
    },
  }
  registry.register(MODULE_NAMES.DIRECTORY, directoryModule)

  return {
    assetModule,
    mediaModule,
    directoryModule,
    module: createUnifiedTextAssetModule(registry),
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  memory.files.clear()
  memory.directories.clear()
  await globalMetaFileManager.initialize('project')
})

describe('text asset meta persistence', () => {
  const textMeta = {
    version: '1.0.0',
    id: 'text_scene',
    assetKind: 'text',
    name: 'scene-notes.json',
    ext: '.json',
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    parentDirectoryId: 'dir_root',
    encoding: 'utf-8',
    language: 'json',
  }

  it('retains text asset metadata when reopening a project', () => {
    expect(parseLibraryAssetMetaFile(textMeta)).toEqual(textMeta)
  })

  it.each([
    ['unsupported extension', { ext: '.html' }],
    ['media version', { version: '4.0.0' }],
    ['non UTF-8 encoding', { encoding: 'utf-16' }],
    ['mismatched language', { language: 'markdown' }],
    ['name without matching extension', { name: 'scene-notes' }],
  ])('rejects text meta with %s', (_label, patch) => {
    expect(() => parseLibraryAssetMetaFile({ ...textMeta, ...patch })).toThrow()
  })
})

describe('text file name rules', () => {
  it('adds the selected extension when creating a text file', () => {
    expect(resolveCreateTextFileName('scene-notes', '.md')).toMatchObject({
      ok: true,
      name: 'scene-notes.md',
    })
    expect(resolveCreateTextFileName('scene-notes.MD', '.md')).toMatchObject({
      ok: true,
      name: 'scene-notes.md',
    })
  })

  it('rejects a text extension that differs from the selected create format', () => {
    expect(resolveCreateTextFileName('scene-notes.md', '.json')).toMatchObject({
      ok: false,
      code: 'extension_mismatch',
    })
  })

  it('requires a complete current extension when renaming and never appends one', () => {
    expect(validateTextAssetFileName('scene-notes', '.md')).toMatchObject({
      ok: false,
      code: 'missing_extension',
    })
    expect(validateTextAssetFileName('scene-notes.txt', '.md')).toMatchObject({
      ok: false,
      code: 'extension_mismatch',
    })
    expect(validateTextAssetFileName('scene-notes.MD', '.md')).toMatchObject({
      ok: true,
      name: 'scene-notes.MD',
    })
  })

  it('formats text byte sizes', () => {
    expect(formatTextByteSize(12)).toBe('12 B')
  })
})

describe('text asset runtime', () => {
  it('creates JSON content and meta, then reads and saves the body', async () => {
    const { module, assets } = createHarness()
    const created = await module.createTextAsset({
      name: 'scene-notes',
      ext: '.json',
      parentDirectoryId: 'dir_root',
    })

    if (!created.success) throw new Error(created.error)
    const asset = created.asset
    expect(assets).toContain(asset)
    expect(asset.name).toBe('scene-notes.json')
    expect(memory.files.get(`projects/project/media/${asset.id}.json`)).toBe('{}\n')

    const meta = JSON.parse(String(memory.files.get(`projects/project/media/${asset.id}.meta`)))
    expect(meta).toMatchObject({
      version: '1.0.0',
      assetKind: 'text',
      name: 'scene-notes.json',
      ext: '.json',
      language: 'json',
    })

    await expect(module.ensureTextContent(asset.id)).resolves.toEqual({
      success: true,
      content: '{}\n',
    })

    await expect(module.saveTextContent(asset.id, '{"title":"Scene"}\n')).resolves.toEqual({
      success: true,
    })
    expect(memory.files.get(`projects/project/media/${asset.id}.json`)).toBe('{"title":"Scene"}\n')
  })

  it('does not append the extension when renaming a text asset', async () => {
    const { module, assetModule } = createHarness()
    const created = await module.createTextAsset({
      name: 'notes',
      ext: '.md',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)

    await expect(assetModule.renameAsset(created.asset.id, 'drafts')).resolves.toMatchObject({
      success: false,
      code: 'missing_extension',
    })
    expect(created.asset.name).toBe('notes.md')

    await expect(assetModule.renameAsset(created.asset.id, 'drafts.md')).resolves.toEqual({
      success: true,
    })
    expect(created.asset.name).toBe('drafts.md')
  })

  it('waits for the project library lock and aborts when the asset is deleted', async () => {
    const { module, assets } = createHarness()
    const created = await module.createTextAsset({
      name: 'race-notes',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)
    const contentPath = `projects/project/media/${created.asset.id}.txt`

    let releaseLock!: () => void
    let notifyAcquired!: () => void
    const acquired = new Promise<void>((resolve) => {
      notifyAcquired = resolve
    })
    const gate = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    const holder = withProjectLibraryLock(
      { projectId: 'project', workspaceKey: null },
      async () => {
        notifyAcquired()
        await gate
      },
    )
    await acquired

    const saving = module.saveTextContent(created.asset.id, 'changed')
    await Promise.resolve()
    const index = assets.indexOf(created.asset)
    if (index >= 0) assets.splice(index, 1)
    releaseLock()
    await holder

    await expect(saving).resolves.toMatchObject({ success: false })
    expect(memory.files.get(contentPath)).toBe('')
  })

  it('keeps the synchronous name update contract while persisting meta under lock', async () => {
    const { module, assetModule } = createRealDeletionHarness()
    const created = await module.createTextAsset({
      name: 'sync-name',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)

    const result = assetModule.updateAssetName(created.asset.id, 'renamed.txt')
    expect(result).toEqual({ ok: true })
    expect(created.asset.name).toBe('renamed.txt')
    expect(result).not.toHaveProperty('then')

    await new Promise((resolve) => setTimeout(resolve, 0))
    const meta = JSON.parse(
      String(memory.files.get(`projects/project/media/${created.asset.id}.meta`)),
    )
    expect(meta.name).toBe('renamed.txt')
  })
  it('serializes real deletion with saving and clears the deleting marker', async () => {
    const { module, assetModule } = createRealDeletionHarness()
    const created = await module.createTextAsset({
      name: 'delete-race',
      ext: '.md',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)
    const contentPath = `projects/project/media/${created.asset.id}.md`
    const metaPath = `projects/project/media/${created.asset.id}.meta`

    let releaseLock!: () => void
    let notifyAcquired!: () => void
    const acquired = new Promise<void>((resolve) => {
      notifyAcquired = resolve
    })
    const gate = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    const holder = withProjectLibraryLock(
      { projectId: 'project', workspaceKey: null },
      async () => {
        notifyAcquired()
        await gate
      },
    )
    await acquired

    const deleting = assetModule.removeAsset(created.asset.id)
    const saving = module.saveTextContent(created.asset.id, '# changed\n')
    await new Promise((resolve) => setTimeout(resolve, 0))

    // 两个真实操作都在等待同一把锁，锁内文件尚未被删除。
    expect(memory.files.has(contentPath)).toBe(true)
    expect(memory.files.has(metaPath)).toBe(true)

    releaseLock()
    await holder
    await expect(deleting).resolves.toBeUndefined()

    // 成功删除后 deletingAssets 必须释放，不能继续阻止同一对象的后续操作。
    expect(() => globalMetaFileManager.assertAssetActive(created.asset)).not.toThrow()

    await expect(saving).resolves.toMatchObject({ success: false })
    expect(memory.files.has(contentPath)).toBe(false)
    expect(memory.files.has(metaPath)).toBe(false)
  })

  it('deletes linked media without re-acquiring the project library lock', async () => {
    const { assetModule } = createRealDeletionHarness()
    const record = {
      type: 'linked-file' as const,
      handleKind: 'file' as const,
      handleId: 'linked-1',
      size: 1,
      contentSha256: 'a'.repeat(64),
    }
    const linked = createUnifiedMediaItemData(
      'media_linked',
      'linked.mp4',
      createLinkedFileSource(record),
      { ext: '.mp4', parentDirectoryId: 'dir_root', mediaType: 'video' },
    )
    const originalWorkspaceKey = Object.getOwnPropertyDescriptor(fileSystemService, 'workspaceKey')
    Object.defineProperty(fileSystemService, 'workspaceKey', {
      configurable: true,
      get: () => 'ws-linked',
    })
    const reconcile = vi
      .spyOn(globalMetaFileManager, 'reconcileLinkedHandles')
      .mockResolvedValue(undefined)

    try {
      assetModule.addAsset(linked)
      const metaPath = `projects/project/media/${linked.id}.meta`
      memory.files.set(metaPath, '{}')

      await assetModule.removeAsset(linked.id)

      expect(memory.files.has(metaPath)).toBe(false)
      expect(assetModule.getAsset(linked.id)).toBeUndefined()
      expect(reconcile).toHaveBeenCalled()
      expect(() => globalMetaFileManager.assertAssetActive(linked)).not.toThrow()
    } finally {
      reconcile.mockRestore()
      if (originalWorkspaceKey) {
        Object.defineProperty(fileSystemService, 'workspaceKey', originalWorkspaceKey)
      } else {
        delete (fileSystemService as unknown as { workspaceKey?: string }).workspaceKey
      }
    }
  })

  it('reports missing content without dropping the asset meta', async () => {
    const { module, assets } = createHarness()
    const created = await module.createTextAsset({
      name: 'notes',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)

    memory.files.delete(`projects/project/media/${created.asset.id}.txt`)
    await expect(module.ensureTextContent(created.asset.id, true)).resolves.toMatchObject({
      success: false,
      code: 'missing',
    })
    expect(created.asset.runtime.contentStatus).toBe('missing')
    expect(assets).toContain(created.asset)
  })

  it('restores text assets from meta when reopening a project', async () => {
    const { module } = createHarness()
    const created = await module.createTextAsset({
      name: 'reopen-notes',
      ext: '.md',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)

    const restored = await new MediaItemLoader().loadMediaItemsFromMeta('project')
    expect(restored).toHaveLength(1)
    expect(restored[0]).toMatchObject({
      assetKind: 'text',
      id: created.asset.id,
      name: 'reopen-notes.md',
      ext: '.md',
      parentDirectoryId: 'dir_root',
    })
  })

  it('rejects a duplicate name in the same directory', async () => {
    const { module } = createHarness()
    await expect(
      module.createTextAsset({ name: 'scene', ext: '.json', parentDirectoryId: 'dir_root' }),
    ).resolves.toMatchObject({ success: true })
    await expect(
      module.createTextAsset({ name: 'scene.json', ext: '.json', parentDirectoryId: 'dir_root' }),
    ).resolves.toMatchObject({ success: false, code: 'duplicate_name' })
  })
})

describe('text asset repository paths', () => {
  it('stores content under the project media directory using the asset id', async () => {
    const repository = new TextAssetRepository(fileSystemService as never)
    const asset = createTextLibraryAssetData('text_path', 'path.md', '.md', 'dir_root')
    await repository.writeContent('project', asset, '# Title\n', { workspaceKey: null })

    expect(memory.files.has('projects/project/media/text_path.md')).toBe(true)
    await expect(repository.readContent('project', asset)).resolves.toBe('# Title\n')
  })
})

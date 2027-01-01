import { beforeEach, describe, expect, it, vi } from 'vitest'
import { asFailure } from '@/core/agent/ptc/runtime/failure'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { AssetOperationError, assetPersistenceService } from '@/core/asset/persistence'
import { computeTextRevision } from '@/core/asset/contentRevision'
import type { AssetContentReadResult } from '@/core/asset/types'
import { assetRuntimeStore } from '@/core/asset/runtimeStore'
import { MediaItemLoader } from '@/core/managers/media/MediaItemLoader'
import { createAssetModule } from '@/core/modules/AssetModule'
import { createUnifiedDirectoryModule } from '@/core/modules/UnifiedDirectoryModule'
import { createUnifiedTextAssetModule } from '@/core/modules/UnifiedTextAssetModule'
import { withProjectLibraryLock } from '@/core/directory/libraryLock'
import {
  formatTextByteSize,
  resolveCreateTextFileName,
  validateTextAssetFileName,
} from '@/core/text-assets/textFileDefinitions'
import { ModuleRegistry, MODULE_NAMES } from '@/core/modules/ModuleRegistry'
import { assetRegistry } from '@/core/asset/registryInstance'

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
      workspaceKey: null,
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
      readFileAsBlob: vi.fn(async (path: string) => {
        const content = read(path)
        return typeof content === 'string' ? new Blob([content]) : content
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
    getSiblingItemNames: (parentId: string) =>
      assetModule
        .getAllAssets()
        .filter((asset) => asset.parentDirectoryId === parentId)
        .map((asset) => asset.name),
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

  assetModule.configurePersistenceLibrary({
    getAsset: assetModule.getAsset,
    getDirectory: directoryModule.getDirectory,
    getSiblingItemNames: directoryModule.getSiblingItemNames,
    validateLibraryItemName: directoryModule.validateLibraryItemName,
    addAsset: assetModule.addAsset,
    removeAssetInLock: assetModule.removeAssetInLock,
  })

  return {
    assets: assetModule.assets,
    assetModule,
    directoryModule,
    module: createUnifiedTextAssetModule(registry),
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  memory.files.clear()
  memory.directories.clear()
  await assetPersistenceService.initialize('project')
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

describe('text asset persistence', () => {
  it('creates JSON content and meta, then reads and saves the body', async () => {
    const { module, assets } = createHarness()
    const created = await module.createTextAsset({
      name: 'scene-notes',
      ext: '.json',
      parentDirectoryId: 'dir_root',
    })

    if (!created.success) throw new Error(created.error)
    const asset = created.asset
    expect(assets.value).toContainEqual(asset)
    expect(asset.name).toBe('scene-notes.json')
    expect(asset.family).toBe('text')
    expect(asset.format).toBe('text.json')
    expect(memory.files.get(`projects/project/assets/${asset.id}.json`)).toBe('{}\n')

    const meta = JSON.parse(String(memory.files.get(`projects/project/assets/${asset.id}.meta`)))
    expect(meta).toMatchObject({
      kind: 'asset',
      schemaVersion: 1,
      family: 'text',
      format: 'text.json',
      name: 'scene-notes.json',
      content: { storageKind: 'text', extension: '.json' },
      metadata: { encoding: 'utf-8', language: 'json' },
    })

    const firstRead = await module.ensureTextContent(asset.id)
    expect(firstRead).toMatchObject({ success: true, content: '{}\n' })
    expect(firstRead.success && firstRead.revision).toMatch(/^[0-9a-f]{64}$/)

    const saved = await module.saveTextContent(asset.id, '{"title":"Scene"}\n')
    expect(saved).toMatchObject({ success: true })
    expect(saved.success && saved.revision).toMatch(/^[0-9a-f]{64}$/)
    expect(memory.files.get(`projects/project/assets/${asset.id}.json`)).toBe('{"title":"Scene"}\n')
    expect(asset.content.byteLength).toBe(18)
    await expect(module.ensureTextContent(asset.id)).resolves.toMatchObject({
      success: true,
      content: '{"title":"Scene"}\n',
    })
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
    const { module, assetModule } = createHarness()
    const created = await module.createTextAsset({
      name: 'race-notes',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)
    const contentPath = `projects/project/assets/${created.asset.id}.txt`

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
      async (lock) => {
        notifyAcquired()
        await gate
        await assetModule.removeAssetInLock(created.asset.id, lock)
      },
    )
    await acquired

    const saving = module.saveTextContent(created.asset.id, 'changed')
    await Promise.resolve()
    releaseLock()
    await holder

    await expect(saving).resolves.toMatchObject({ success: false })
    expect(assetModule.getAsset(created.asset.id)).toBeUndefined()
    expect(memory.files.has(contentPath)).toBe(false)
  })

  it('removes content, meta and runtime state together', async () => {
    const { module, assetModule } = createHarness()
    const created = await module.createTextAsset({
      name: 'delete-me',
      ext: '.md',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)
    const contentPath = `projects/project/assets/${created.asset.id}.md`
    const metaPath = `projects/project/assets/${created.asset.id}.meta`

    await assetModule.removeAsset(created.asset.id)

    expect(memory.files.has(contentPath)).toBe(false)
    expect(memory.files.has(metaPath)).toBe(false)
    expect(assetModule.getAsset(created.asset.id)).toBeUndefined()
    expect(assetRuntimeStore.getState(created.asset.id).contentStatus).toBe('idle')
  })

  it('reports missing content without dropping the asset meta', async () => {
    const { module, assets } = createHarness()
    const created = await module.createTextAsset({
      name: 'notes',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)

    memory.files.delete(`projects/project/assets/${created.asset.id}.txt`)
    await expect(module.ensureTextContent(created.asset.id)).resolves.toMatchObject({
      success: false,
      code: 'missing',
    })
    expect(assetRuntimeStore.getState(created.asset.id).contentStatus).toBe('missing')
    expect(assets.value).toContainEqual(created.asset)
    expect(memory.files.has(`projects/project/assets/${created.asset.id}.meta`)).toBe(true)
  })

  it('restores text assets from meta when reopening a project', async () => {
    const { module } = createHarness()
    const created = await module.createTextAsset({
      name: 'reopen-notes',
      ext: '.md',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)

    const restored = await new MediaItemLoader().loadAssetsFromMeta('project')
    expect(restored).toHaveLength(1)
    expect(restored[0]).toMatchObject({
      family: 'text',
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

describe('text asset storage paths', () => {
  it('stores content under the unified assets directory using the asset id', () => {
    expect(
      fileSystemService.paths.getAssetContentPath('project', {
        id: 'text_path',
        content: { extension: '.md' },
      }),
    ).toBe('projects/project/assets/text_path.md')
  })
})

function textContentOf(read: AssetContentReadResult): string {
  if (read.content.kind !== 'text') throw new Error('正文不是文本')
  return read.content.value
}

async function expectContentError(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.catch((caught: unknown) => caught)
  if (!(error instanceof AssetOperationError)) {
    throw new Error(`应返回 AssetOperationError(${code})，实际为 ${String(error)}`)
  }
  expect(error.code).toBe(code)
}

describe('text content read contract', () => {
  it('reads the disk on every call and sees external edits with a new revision', async () => {
    const { module } = createHarness()
    const created = await module.createTextAsset({
      name: 'external-edit',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'version A',
    })
    if (!created.success) throw new Error(created.error)
    const contentPath = `projects/project/assets/${created.asset.id}.txt`

    const first = await assetPersistenceService.readContent(created.asset)
    expect(textContentOf(first)).toBe('version A')

    await fileSystemService.writeFile(contentPath, 'version B')

    const second = await assetPersistenceService.readContent(created.asset)
    expect(textContentOf(second)).toBe('version B')
    expect(second.revision).not.toBe(first.revision)
  })

  it('never returns a cached body even when the status is already ready', async () => {
    const { module } = createHarness()
    const created = await module.createTextAsset({
      name: 'stale-ready',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'before',
    })
    if (!created.success) throw new Error(created.error)
    const contentPath = `projects/project/assets/${created.asset.id}.txt`

    await expect(module.ensureTextContent(created.asset.id)).resolves.toMatchObject({
      success: true,
      content: 'before',
    })
    expect(assetRuntimeStore.getState(created.asset.id).contentStatus).toBe('ready')

    await fileSystemService.writeFile(contentPath, 'after external edit')
    await expect(module.ensureTextContent(created.asset.id)).resolves.toMatchObject({
      success: true,
      content: 'after external edit',
    })
  })

  it.each(['multiline\nsecond line', '多字节 · 漢字 🎬'])(
    'computes a stable revision and byte length for %j',
    async (value) => {
      const { module } = createHarness()
      const created = await module.createTextAsset({
        name: 'unicode',
        ext: '.txt',
        parentDirectoryId: 'dir_root',
        content: value,
      })
      if (!created.success) throw new Error(created.error)

      const read = await assetPersistenceService.readContent(created.asset)
      expect(textContentOf(read)).toBe(value)
      expect(read.revision).toBe(await computeTextRevision(value))
      expect(read.byteLength).toBe(new TextEncoder().encode(value).length)

      const again = await assetPersistenceService.readContent(created.asset)
      expect(again.revision).toBe(read.revision)
    },
  )

  it('rejects a stale expectedRevision without touching the disk', async () => {
    const { module } = createHarness()
    const created = await module.createTextAsset({
      name: 'conflict',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'version A',
    })
    if (!created.success) throw new Error(created.error)
    const contentPath = `projects/project/assets/${created.asset.id}.txt`

    const first = await assetPersistenceService.readContent(created.asset)
    await fileSystemService.writeFile(contentPath, 'version B')

    await expectContentError(
      assetPersistenceService.saveContent(
        created.asset,
        { kind: 'text', value: 'based on A' },
        { expectedRevision: first.revision },
      ),
      'content_conflict',
    )
    expect(memory.files.get(contentPath)).toBe('version B')
  })

  it('writes when expectedRevision matches the disk content', async () => {
    const { module } = createHarness()
    const created = await module.createTextAsset({
      name: 'compare-ok',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'version A',
    })
    if (!created.success) throw new Error(created.error)
    const contentPath = `projects/project/assets/${created.asset.id}.txt`

    const first = await assetPersistenceService.readContent(created.asset)
    await assetPersistenceService.saveContent(
      created.asset,
      { kind: 'text', value: 'version A2' },
      { expectedRevision: first.revision },
    )

    expect(memory.files.get(contentPath)).toBe('version A2')
    const after = await assetPersistenceService.readContent(created.asset)
    expect(textContentOf(after)).toBe('version A2')
    expect(after.revision).not.toBe(first.revision)
  })

  it('uses the same body for the revision check and rollback after a failed save', async () => {
    const { module } = createHarness()
    const result = await module.createTextAsset({
      name: 'single-read',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'version A',
    })
    if (!result.success) throw Error(result.error)
    const before = new Map(memory.files)
    const reads = vi.mocked(fileSystemService.readFileAsBlob).mockClear()
    const write = vi.mocked(fileSystemService.writeFile)
    let readsBeforeWriting = 0
    write
      .mockImplementationOnce(async (path, content) => {
        readsBeforeWriting = reads.mock.calls.length
        memory.files.set(path, content)
      })
      .mockRejectedValueOnce(new Error('Meta failed'))
    await expect(
      assetPersistenceService.saveContent(
        result.asset,
        { kind: 'text', value: 'version B' },
        { expectedRevision: await computeTextRevision('version A') },
      ),
    ).rejects.toThrow('保存资产 Meta 失败')
    expect(readsBeforeWriting).toBe(1)
    expect(memory.files).toEqual(before)
  })

  it('does not recreate missing content when a save requires a previous revision', async () => {
    const { module } = createHarness()
    const result = await module.createTextAsset({
      name: 'missing',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'first',
    })
    if (!result.success) throw Error(result.error)
    memory.files.delete(`projects/project/assets/${result.asset.id}.txt`)
    const writes = vi.mocked(fileSystemService.writeFile).mockClear()
    await expectContentError(
      assetPersistenceService.saveContent(
        result.asset,
        { kind: 'text', value: 'second' },
        { expectedRevision: await computeTextRevision('first') },
      ),
      'content_missing',
    )
    expect(writes).not.toHaveBeenCalled()
  })

  it('rechecks permission after reading the rollback snapshot and before writing', async () => {
    const { module } = createHarness()
    const result = await module.createTextAsset({
      name: 'permission',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'first',
    })
    if (!result.success) throw Error(result.error)
    const writes = vi.mocked(fileSystemService.writeFile).mockClear()
    let allowed = true
    const read = vi.mocked(fileSystemService.readFile)
    const original = read.getMockImplementation()!
    read.mockImplementationOnce(async (...args) => {
      const meta = await original(...args)
      allowed = false
      return meta
    })
    const beforeCommit = () => {
      if (!allowed) throw Error('permission revoked')
    }
    await expect(
      assetPersistenceService.saveContent(
        result.asset,
        { kind: 'text', value: 'second' },
        { beforeCommit },
      ),
    ).rejects.toThrow('permission revoked')
    expect(writes).not.toHaveBeenCalled()
  })

  it('reports content_missing without dropping the asset meta', async () => {
    const { module, assetModule } = createHarness()
    const created = await module.createTextAsset({
      name: 'missing-body',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)
    const metaPath = `projects/project/assets/${created.asset.id}.meta`

    memory.files.delete(`projects/project/assets/${created.asset.id}.txt`)

    await expectContentError(assetPersistenceService.readContent(created.asset), 'content_missing')
    expect(memory.files.has(metaPath)).toBe(true)
    expect(assetModule.getAsset(created.asset.id)).toBe(created.asset)
  })

  it('rejects reads of an asset from a previous project session', async () => {
    const { module } = createHarness()
    const created = await module.createTextAsset({
      name: 'previous-project',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)

    await assetPersistenceService.initialize('other-project')

    await expectContentError(
      assetPersistenceService.readContent(created.asset),
      'workspace_changed',
    )
  })

  it('keeps no asset content after reading many text assets', async () => {
    const { module } = createHarness()
    for (let index = 0; index < 100; index += 1) {
      const created = await module.createTextAsset({
        name: `bulk-${index}`,
        ext: '.txt',
        parentDirectoryId: 'dir_root',
        content: `body ${index}`,
      })
      if (!created.success) throw new Error(created.error)
      await expect(module.ensureTextContent(created.asset.id)).resolves.toMatchObject({
        success: true,
        content: `body ${index}`,
      })
    }

    // 运行时容器不缓存正文：只有展示状态和正文变更版本，状态里也没有正文字段。
    expect(Object.keys(assetRuntimeStore).sort()).toEqual(['contentVersions', 'states'])
    const states = (
      assetRuntimeStore as unknown as { states: Map<string, Record<string, unknown>> }
    ).states
    expect(states.size).toBe(100)
    for (const state of states.values()) {
      expect(Object.keys(state).sort()).toEqual(['contentStatus'])
    }
  })
})

describe('text content save guards', () => {
  it('rejects content beyond the format maxBytes without writing', async () => {
    const { module } = createHarness()
    const created = await module.createTextAsset({
      name: 'too-large',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'small',
    })
    if (!created.success) throw new Error(created.error)
    const contentPath = `projects/project/assets/${created.asset.id}.txt`

    const format = assetRegistry.getFormat('text.txt')?.format
    if (!format) throw new Error('text.txt 未注册')
    const previousMaxBytes = format.maxBytes
    format.maxBytes = 4
    try {
      await expectContentError(
        assetPersistenceService.saveContent(created.asset, { kind: 'text', value: 'five5' }),
        'content_too_large',
      )
    } finally {
      format.maxBytes = previousMaxBytes
    }

    expect(memory.files.get(contentPath)).toBe('small')
    expect(created.asset.content.byteLength).toBe(5)
  })

  it('restores the previous body when the written content fails verification', async () => {
    const { module } = createHarness()
    const created = await module.createTextAsset({
      name: 'verify-fail',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'stable body',
    })
    if (!created.success) throw new Error(created.error)
    const asset = created.asset
    const contentPath = `projects/project/assets/${asset.id}.txt`
    const writeFile = vi.mocked(fileSystemService.writeFile)
    const original = writeFile.getMockImplementation()

    // 模拟正文只写了一部分：写入本身成功，但落盘长度与预期不符。
    writeFile.mockImplementationOnce(async (path, content, options) => {
      const truncated = typeof content === 'string' ? content.slice(0, 2) : content
      await original?.(path, truncated, options)
    })

    try {
      await expectContentError(
        assetPersistenceService.saveContent(asset, { kind: 'text', value: 'replacement body' }),
        'persistence_failed',
      )
    } finally {
      if (original) writeFile.mockImplementation(original)
    }

    expect(memory.files.get(contentPath)).toBe('stable body')
    expect(asset.content.byteLength).toBe('stable body'.length)
  })

  it('refuses to write meta for an asset deleted earlier in the session', async () => {
    const { module, assetModule } = createHarness()
    const created = await module.createTextAsset({
      name: 'deleted',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)
    const asset = created.asset
    const metaPath = `projects/project/assets/${asset.id}.meta`

    await expect(assetPersistenceService.deleteAssetFiles(asset)).resolves.toMatchObject({
      success: true,
    })
    expect(memory.files.has(metaPath)).toBe(false)

    const restoredAsset = assetModule.getAsset(asset.id) ?? asset
    await expect(assetPersistenceService.saveMeta(restoredAsset)).resolves.toBe(false)
    expect(memory.files.has(metaPath)).toBe(false)
  })

  it('discards a meta write that lands while the asset is being deleted', async () => {
    const { module } = createHarness()
    const created = await module.createTextAsset({
      name: 'late-meta',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
    })
    if (!created.success) throw new Error(created.error)
    const asset = created.asset
    const metaPath = `projects/project/assets/${asset.id}.meta`
    const writeFile = vi.mocked(fileSystemService.writeFile)
    const original = writeFile.getMockImplementation()
    let release!: () => void
    let enteredWrite!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const writeStarted = new Promise<void>((resolve) => {
      enteredWrite = resolve
    })

    // Meta 写入进入文件层后先卡住，删除在写入过程中完成，复现自动保存与删除的并发窗口。
    writeFile.mockImplementation(async (path, content, options) => {
      if (path === metaPath) {
        enteredWrite()
        await gate
      }
      await original?.(path, content, options)
    })

    try {
      const saving = assetPersistenceService.saveMeta(asset)
      await writeStarted
      await expect(assetPersistenceService.deleteAssetFiles(asset)).resolves.toMatchObject({
        success: true,
      })
      release()
      await expect(saving).resolves.toBe(false)
    } finally {
      release()
      if (original) writeFile.mockImplementation(original)
    }

    // 落盘发生在删除之后：Meta 必须被撤销，写入也不能算成功。
    expect(memory.files.has(metaPath)).toBe(false)
    const metaDeletes = vi
      .mocked(fileSystemService.deleteFile)
      .mock.calls.filter(([path]) => path === metaPath)
    expect(metaDeletes.length).toBeGreaterThanOrEqual(2)
  })
})

it.each(['read', 'overwrite', 'remove'] as const)(
  'ends %s without waiting for blocked storage and leaves the original intact',
  async (action) => {
    const { module, assetModule } = createHarness()
    const created = await module.createTextAsset({
      name: 'keep',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'original',
    })
    if (!created.success) throw Error(created.error)
    const { id } = created.asset
    const before = new Map(memory.files)
    const gate = Promise.withResolvers<void>(),
      entered = Promise.withResolvers<void>()
    const controller = new AbortController()
    const holder = withProjectLibraryLock(
      { projectId: 'project', workspaceKey: null },
      async () => {
        entered.resolve()
        await gate.promise
      },
    )
    const read = Promise.withResolvers<Blob>()
    await entered.promise
    try {
      const { signal } = controller
      if (action === 'read')
        vi.mocked(fileSystemService.readFileAsBlob).mockImplementationOnce(() => read.promise)
      const pending =
        action === 'read'
          ? module.ensureTextContent(id, signal)
          : action === 'remove'
            ? assetModule.removeAsset(id, { signal })
            : module.saveTextContent(id, 'changed', { signal })
      controller.abort()
      await expect(pending).rejects.toBe(signal.reason)
      gate.resolve()
      await withProjectLibraryLock({ projectId: 'project', workspaceKey: null }, async () => {})
      expect(memory.files).toEqual(before)
      expect(assetModule.getAsset(id)?.name).toBe('keep.txt')
      await expect(module.ensureTextContent(id)).resolves.toMatchObject({ content: 'original' })
    } finally {
      gate.resolve()
      if (action === 'read') read.reject(Error('late'))
      await holder
    }
  },
)
it('finishes deletion after removeEntry is issued and rejects late meta writes', async () => {
  const { module, assetModule } = createHarness()
  const result = await module.createTextAsset({
    name: 'gone',
    ext: '.txt',
    parentDirectoryId: 'dir_root',
    content: 'text',
  })
  if (!result.success) throw Error(result.error)
  const controller = new AbortController()
  const entered = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<void>()
  vi.mocked(fileSystemService.deleteFile).mockImplementationOnce(async (path) => {
    entered.resolve()
    await gate.promise
    memory.files.delete(path)
  })
  const operation = assetModule.removeAsset(result.asset.id, { signal: controller.signal })
  try {
    await entered.promise
    controller.abort()
    gate.resolve()
    await operation
    expect(assetModule.getAsset(result.asset.id)).toBeUndefined()
    expect(await assetPersistenceService.saveMeta(result.asset)).toBe(false)
    expect([...memory.files.keys()].filter((p) => p.includes(result.asset.id))).toEqual([])
  } finally {
    gate.resolve()
  }
})

it.each(['meta failure', 'delete failure'] as const)(
  'recovers the original content and metadata on cancellation during %s',
  async (phase) => {
    const { module, assetModule } = createHarness()
    const result = await module.createTextAsset({
      name: 'stable',
      ext: '.txt',
      parentDirectoryId: 'dir_root',
      content: 'saved',
    })
    if (!result.success) throw Error(result.error)
    const { asset } = result
    const before = new Map(memory.files)
    const controller = new AbortController()
    const { signal } = controller
    if (phase === 'meta failure') {
      vi.mocked(fileSystemService.writeFile)
        .mockImplementationOnce(async (path, content) => {
          memory.files.set(path, content)
          controller.abort()
        })
        .mockRejectedValueOnce(new Error('metadata not writable'))
      await expect(
        assetPersistenceService.saveContent(asset, { kind: 'text', value: 'new text' }, { signal }),
      ).rejects.toThrow()
    } else {
      vi.mocked(fileSystemService.deleteFile)
        .mockImplementationOnce(async (path) => {
          memory.files.delete(path)
          controller.abort()
        })
        .mockRejectedValueOnce(new Error('cannot remove body'))
      const error = await assetModule.removeAsset(asset.id, { signal }).catch((error) => error)
      expect(error).toBe(signal.reason)
    }
    expect(signal.aborted).toBe(true)
    expect(memory.files).toEqual(before)
    expect(assetModule.getAsset(asset.id)).toBe(asset)
    expect(asset.content.byteLength).toBe(5)
    expect(await assetPersistenceService.saveMeta(asset)).toBe(true)
    await expect(module.ensureTextContent(asset.id)).resolves.toMatchObject({ content: 'saved' })
  },
)

it('aborts a new content size check before publishing Meta and releases the library lock', async () => {
  const { module, assets } = createHarness()
  const gate = Promise.withResolvers<Blob>()
  const entered = Promise.withResolvers<AbortSignal | undefined>()
  const controller = new AbortController()
  vi.mocked(fileSystemService.readFileAsBlob).mockImplementationOnce((_path, signal) => {
    entered.resolve(signal)
    return gate.promise
  })
  const request = {
    name: 'draft',
    ext: '.txt',
    parentDirectoryId: 'dir_root',
    content: 'first',
  } as const
  const pending = module.createTextAsset({ ...request, signal: controller.signal })
  try {
    expect(await entered.promise).toBe(controller.signal)
    expect(memory.files.size).toBe(1)
    controller.abort()
    await expect(pending).rejects.toBe(controller.signal.reason)
    expect(assets.value).toHaveLength(0)
    expect(memory.files.size).toBe(0)
    expect((await module.createTextAsset(request)).success).toBe(true)
  } finally {
    gate.resolve(new Blob(['first']))
  }
  expect(assets.value).toHaveLength(1)
})

it('cancels the new text revision before the first write', async () => {
  const { module } = createHarness()
  const result = await module.createTextAsset({
    name: 'old',
    ext: '.txt',
    parentDirectoryId: 'dir_root',
    content: 'first',
  })
  if (!result.success) throw Error(result.error)
  const before = new Map(memory.files)
  const controller = new AbortController()
  const entered = Promise.withResolvers<void>()
  const cancelled = vi.fn()
  const stream = vi.spyOn(Blob.prototype, 'stream').mockImplementationOnce(() => {
    entered.resolve()
    return new ReadableStream({ cancel: cancelled })
  })
  try {
    const pending = module.saveTextContent(result.asset.id, 'changed', {
      signal: controller.signal,
    })
    await entered.promise
    controller.abort()
    await expect(pending).rejects.toBe(controller.signal.reason)
    expect(cancelled).toHaveBeenCalledOnce()
    expect(memory.files).toEqual(before)
  } finally {
    stream.mockRestore()
  }
})

it('keeps a committed autosave if deletion is cancelled during preflight', async () => {
  const { module, assetModule } = createHarness()
  const result = await module.createTextAsset({
    name: 'keep',
    ext: '.txt',
    parentDirectoryId: 'dir_root',
    content: 'body',
  })
  if (!result.success) throw Error(result.error)
  const { asset } = result
  const saved = Promise.withResolvers<void>()
  const releaseSave = Promise.withResolvers<void>()
  const preflight = Promise.withResolvers<void>()
  const releaseCheck = Promise.withResolvers<boolean>()
  const controller = new AbortController()
  vi.mocked(fileSystemService.writeFile).mockImplementationOnce(async (path, content) => {
    memory.files.set(path, content)
    saved.resolve()
    await releaseSave.promise
  })
  try {
    const saving = assetPersistenceService.saveMeta(asset)
    await saved.promise
    vi.mocked(fileSystemService.fileExists).mockImplementationOnce(() => {
      preflight.resolve()
      return releaseCheck.promise
    })
    const deleting = assetModule.removeAsset(asset.id, { signal: controller.signal })
    await preflight.promise
    releaseSave.resolve()
    await expect(saving).resolves.toBe(true)
    controller.abort()
    releaseCheck.resolve(true)
    await expect(deleting).rejects.toBe(controller.signal.reason)
    expect(assetModule.getAsset(asset.id)).toBeDefined()
    expect(fileSystemService.deleteFile).not.toHaveBeenCalled()
    expect(memory.files.has(`projects/project/assets/${asset.id}.meta`)).toBe(true)
    expect(memory.files.get(`projects/project/assets/${asset.id}.txt`)).toBe('body')
    expect(await assetPersistenceService.saveMeta(asset)).toBe(true)
  } finally {
    releaseSave.resolve()
    releaseCheck.resolve(true)
  }
})

function directoryHarness() {
  const registry = new ModuleRegistry()
  const assets = createAssetModule(registry)
  registry.register(MODULE_NAMES.ASSET, assets)
  const dirs = createUnifiedDirectoryModule(registry)
  const root = dirs.initializeRootDirectory().id
  function folder(name: string, parent = root) {
    const result = dirs.createDirectory(name, parent)
    if (!result.success) throw new Error(result.error)
    return result.directory.id
  }
  function write(parentDirectoryId: string, signal?: AbortSignal) {
    return assetPersistenceService.createTextAsset({
      name: 'item.txt',
      ext: '.txt',
      content: 'body',
      parentDirectoryId,
      signal,
    })
  }
  return { assets, dirs, folder, write }
}

it.each(['asset', 'empty'] as const)(
  'does not follow a moved subtree when deleting its former parent (%s)',
  async (mode) => {
    const { assets, dirs, folder, write } = directoryHarness()
    const source = folder('src')
    const nested = folder('nested', source)
    const leaf = folder('leaf', nested)
    const destination = folder('dst')
    const first = await write(source)
    const second = mode === 'asset' ? await write(leaf) : undefined
    const remove = vi.mocked(fileSystemService.deleteFile)
    remove.mockImplementationOnce(async (path) => {
      expect(dirs.moveDirectoryToParent(nested, destination).success).toBe(true)
      memory.files.delete(path)
    })
    await expect(dirs.deleteDirectory(source)).resolves.toMatchObject({
      success: false,
      code: 'state_mismatch',
      deletedMediaIds: [first.id],
    })
    expect(dirs.getDirectory(destination)?.childDirIds).toEqual([nested])
    expect(dirs.getDirectory(nested)?.parentId).toBe(destination)
    expect(dirs.getDirectory(leaf)?.parentId).toBe(nested)
    expect(dirs.getDirectory(source)).toBeDefined()
    if (second) {
      expect(assets.getAsset(second.id)?.parentDirectoryId).toBe(leaf)
      expect(memory.files.get(`projects/project/assets/${second.id}.txt`)).toBe('body')
    }
  },
)

it.each(['delete', 'move', 'conflict', 'cancel'] as const)(
  'revalidates the target independently of cancellation after creating Meta (%s)',
  async (phase) => {
    const { assets, dirs, folder, write } = directoryHarness()
    const parent = folder('target')
    const controller = new AbortController()
    const persist = vi.mocked(fileSystemService.writeFile)
    const original = persist.getMockImplementation()!
    persist.mockImplementationOnce(original).mockImplementationOnce(async (...args) => {
      await original(...args)
      if (phase === 'delete') expect(dirs.removeEmptyDirectory(parent).success).toBe(true)
      if (phase === 'move')
        expect(dirs.moveDirectoryToParent(parent, folder('dst')).success).toBe(true)
      if (phase === 'conflict') folder('item.txt', parent)
      if (phase === 'cancel') controller.abort()
    })
    const writing = write(parent, controller.signal)
    if (phase === 'cancel') {
      const asset = await writing
      expect(assets.getAsset(asset.id)).toBeDefined()
      expect(memory.files.size).toBe(2)
    } else {
      await expect(writing.catch(asFailure)).resolves.toMatchObject({
        code: phase === 'conflict' ? 'path_exists' : 'directory_not_found',
      })
      expect(assets.getAllAssets()).toHaveLength(0)
      expect(memory.files.size).toBe(0)
    }
  },
)

it('checks the allocated copy name again after writing the body and rolls it back on failure', async () => {
  const { assets, folder, write } = directoryHarness()
  const parent = folder('target')
  await write(parent)
  const before = new Map(memory.files)
  const checkName = vi.fn((name: string) => {
    if (memory.files.size > before.size) throw new Error('changed target')
    expect(name).toBe('item (2).txt')
  })
  await expect(
    assetPersistenceService.importFile({
      file: new File(['new'], 'item.txt', { type: 'text/plain' }),
      targetDirectoryId: parent,
      nameConflict: 'copy',
      beforeCommit: checkName,
    }),
  ).rejects.toThrow('changed target')
  expect(checkName).toHaveBeenLastCalledWith('item (2).txt')
  expect(assets.getAllAssets()).toHaveLength(1)
  expect(memory.files).toEqual(before)
})

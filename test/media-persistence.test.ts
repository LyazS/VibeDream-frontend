import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { assetPersistenceService } from '@/core/asset/persistence'
import { MediaItemLoader } from '@/core/managers/media/MediaItemLoader'
import { createUnifiedMediaItemData } from '@/core/mediaitem/types'
import { UserSelectedFileSourceFactory } from '@/core/datasource/providers/user-selected/UserSelectedFileSource'
import { UserSelectedFileProcessor } from '@/core/datasource/providers/user-selected/UserSelectedFileProcessor'
import { isMediaAsset } from '@/core/asset/types'
import { generateMediaId } from '@/core/utils/idGenerator'
import { extractExtension } from '@/core/utils/mediaPathUtils'
import { createMediaFamilyDefinition } from '@/core/asset/families/media'

const memory = vi.hoisted(() => ({
  files: new Map<string, string | Blob>(),
  directories: new Set<string>(),
}))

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
      workspaceKey: 'workspace',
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
      listDirectory: vi.fn(async (path: string) => [
        ...Array.from(memory.files.keys())
          .filter((entry) => paths.dirname(entry) === path)
          .map((entry) => ({ path: entry, name: paths.basename(entry), kind: 'file' })),
        ...Array.from(memory.directories)
          .filter((entry) => paths.dirname(entry) === path)
          .map((entry) => ({ path: entry, name: paths.basename(entry), kind: 'directory' })),
      ]),
      deleteDirectory: vi.fn(async (path: string) => {
        for (const entry of memory.files.keys()) {
          if (entry.startsWith(`${path}/`)) memory.files.delete(entry)
        }
        for (const entry of memory.directories) {
          if (entry === path || entry.startsWith(`${path}/`)) memory.directories.delete(entry)
        }
      }),
    },
  }
})

function createMediaItem(name: string) {
  const file = new File(['original media bytes'], name, { type: 'video/mp4' })
  const ext = extractExtension(name)
  const item = createUnifiedMediaItemData(
    generateMediaId(),
    name,
    UserSelectedFileSourceFactory.createFromFile(file),
    {
      ext,
      format: `media${ext}`,
      mimeType: file.type,
      byteLength: file.size,
      parentDirectoryId: 'dir_root',
      mediaType: ext === '.png' ? 'image' : 'video',
    },
  )
  return { file, item, ext }
}

beforeEach(async () => {
  vi.clearAllMocks()
  memory.files.clear()
  memory.directories.clear()
  await assetPersistenceService.initialize('project')
})

describe('media file identity persistence', () => {
  it.each([
    ['clip.MP4', '.mp4'],
    ['camera.take.MOV', '.mov'],
  ])('imports, renames, reloads and deletes %s using a separate extension', async (name, ext) => {
    const { file, item } = createMediaItem(name)
    expect(item.id).toMatch(/^media_[\w-]{12}$/)
    expect(item.ext).toBe(ext)
    const fileName = `${item.id}${ext}`
    const filePath = `projects/project/assets/${fileName}`
    const metaPath = `projects/project/assets/${item.id}.meta`

    await expect(assetPersistenceService.saveMediaToProject(item, file)).resolves.toMatchObject({
      success: true,
      mediaId: item.id,
      storagePath: `assets/${fileName}`,
    })
    expect([...memory.files.keys()]).toEqual([filePath, metaPath])

    item.name = 'Renamed display.wav'
    await expect(assetPersistenceService.saveMeta(item)).resolves.toBe(true)
    const meta = JSON.parse(await fileSystemService.readFile(metaPath))
    expect(meta).toMatchObject({
      kind: 'asset',
      schemaVersion: 1,
      id: item.id,
      name: item.name,
      family: 'media',
      format: item.format,
      content: { storageKind: 'binary', extension: ext },
      metadata: { mediaType: 'video', source: { type: 'user-selected' } },
    })
    expect(meta).not.toHaveProperty('storagePath')

    const [restored] = await new MediaItemLoader().loadAssetsFromMeta('project')
    if (!isMediaAsset(restored)) throw new Error('Expected a restored media asset')
    expect(restored).toMatchObject({
      id: item.id,
      ext,
      name: item.name,
      parentDirectoryId: 'dir_root',
      family: 'media',
      format: item.format,
    })
    await expect(assetPersistenceService.verifyMediaFileExists(restored)).resolves.toBe(true)
    const prepared = await new UserSelectedFileProcessor().prepareMediaFileForDag(restored)
    expect(prepared.file.name).toBe(fileName)
    expect(prepared.file.type).toBe('video/mp4')
    expect(await prepared.file.text()).toBe('original media bytes')
    expect(`${restored.id}${restored.content.extension}`).toBe(fileName)

    await expect(assetPersistenceService.deleteAssetFiles(restored)).resolves.toEqual({
      success: true,
      deletedMedia: true,
      deletedMeta: true,
    })
    expect(memory.files.size).toBe(0)
  })

  it('rejects an empty project id before scanning meta files', async () => {
    await expect(new MediaItemLoader().loadAssetsFromMeta('')).rejects.toThrow('缺少工程 ID')
  })

  it('streams the selected file into storage without materializing bytes', async () => {
    const { file, item } = createMediaItem('clip.mp4')
    const contentPath = `projects/project/assets/${item.id}.mp4`
    const readSpy = vi.spyOn(file, 'arrayBuffer')

    await expect(assetPersistenceService.saveMediaToProject(item, file)).resolves.toMatchObject({
      success: true,
    })
    expect(readSpy).not.toHaveBeenCalled()
    const contentWrite = vi
      .mocked(fileSystemService.writeFile)
      .mock.calls.find(([path]) => path === contentPath)
    expect(contentWrite?.[1]).toBe(file)

    const stored = memory.files.get(contentPath) as Blob
    const storedReadSpy = vi.spyOn(stored, 'arrayBuffer')
    const loaded = await assetPersistenceService.loadMediaFile(item)
    expect(loaded.size).toBe(file.size)
    expect(await loaded.text()).toBe('original media bytes')
    expect(storedReadSpy).not.toHaveBeenCalled()
  })

  it('imports media files without reading bytes into the heap', async () => {
    const header = new Uint8Array(16)
    header.set([0, 0, 0, 16], 0)
    header.set([0x66, 0x74, 0x79, 0x70], 4)
    header.set([0x69, 0x73, 0x6f, 0x6d], 8)
    const file = new File([header], 'clip.mp4', { type: 'video/mp4' })
    const readSpy = vi.spyOn(file, 'arrayBuffer')
    assetPersistenceService.configureLibrary({
      getAsset: () => undefined,
      hasDirectory: () => true,
      getSiblingItemNames: () => [],
      validateLibraryItemName: (name) => ({ ok: true, normalizedName: name }),
      addAsset: () => undefined,
      removeAssetInLock: async () => undefined,
    })

    const asset = await assetPersistenceService.importFile({
      file,
      targetDirectoryId: 'dir_root',
    })
    expect(asset).toMatchObject({ family: 'media', content: { byteLength: file.size } })
    expect(readSpy).not.toHaveBeenCalled()
    const contentPath = `projects/project/assets/${asset.id}.mp4`
    const contentWrite = vi
      .mocked(fileSystemService.writeFile)
      .mock.calls.find(([path]) => path === contentPath)
    expect(contentWrite?.[1]).toBe(file)
  })

  it('reports a media deletion failure instead of allowing the caller to drop the asset', async () => {
    const { item } = createMediaItem('clip.mp4')
    item.id = 'media_clip'
    memory.files.set('projects/project/assets/media_clip.mp4', new Blob(['video']))
    vi.mocked(fileSystemService.deleteFile).mockRejectedValueOnce(new Error('Write denied'))

    await expect(assetPersistenceService.deleteAssetFiles(item)).resolves.toMatchObject({
      success: false,
      deletedMedia: false,
      error: expect.any(String),
    })
    expect(memory.files.has('projects/project/assets/media_clip.mp4')).toBe(true)
  })

  it('stops saving when the project changes during the content write', async () => {
    const { file, item } = createMediaItem('image.png')
    vi.mocked(fileSystemService.writeFile).mockImplementationOnce(async (path, data) => {
      memory.files.set(path, data as Blob)
      await assetPersistenceService.initialize('next-project')
    })
    expect((await assetPersistenceService.saveMediaToProject(item, file)).success).toBe(false)
    expect([...memory.files.keys()]).toEqual([`projects/project/assets/${item.id}.png`])
  })

  it('rolls back content when saving meta fails', async () => {
    const { item } = createMediaItem('image.png')
    item.id = 'media_rollback'
    const contentPath = `projects/project/assets/${item.id}.png`
    const metaPath = `projects/project/assets/${item.id}.meta`
    const oldBytes = new TextEncoder().encode('old bytes')
    const previousUpdatedAt = '2026-01-01T00:00:00.000Z'
    memory.files.set(contentPath, new Blob([oldBytes], { type: 'image/png' }))
    item.content = { ...item.content, byteLength: oldBytes.byteLength }
    item.updatedAt = previousUpdatedAt
    const oldMeta = JSON.stringify(createMediaFamilyDefinition().serializeMeta(item))
    memory.files.set(metaPath, oldMeta)

    assetPersistenceService.configureLibrary({
      getAsset: (id) => (id === item.id ? item : undefined),
      hasDirectory: () => true,
      getSiblingItemNames: () => [],
      validateLibraryItemName: (name) => ({ ok: true, normalizedName: name }),
      addAsset: () => undefined,
      removeAssetInLock: async () => undefined,
    })

    let metaWriteFailed = false
    vi.mocked(fileSystemService.writeFile).mockImplementation(async (path, data) => {
      if (path === metaPath && !metaWriteFailed) {
        metaWriteFailed = true
        throw new Error('disk full')
      }
      memory.files.set(path, data)
    })
    await expect(
      assetPersistenceService.saveContent(item, {
        kind: 'binary',
        value: new Blob(['new bytes']),
      }),
    ).rejects.toThrow('保存资产 Meta 失败')

    const restoredFile = await fileSystemService.readFileAsBlob(contentPath)
    expect(await restoredFile.text()).toBe('old bytes')
    expect(await fileSystemService.readFile(metaPath)).toBe(oldMeta)
    expect(item.content.byteLength).toBe(oldBytes.byteLength)
    expect(item.updatedAt).toBe(previousUpdatedAt)
    const restored = await assetPersistenceService.readContent(item)
    expect(restored.revision).toBeNull()
    expect(restored.byteLength).toBe(oldBytes.byteLength)
  })

  it('does not resurrect an asset deleted while its content was being saved', async () => {
    const { item } = createMediaItem('image.png')
    item.id = 'media_delete_race'
    const contentPath = `projects/project/assets/${item.id}.png`
    const metaPath = `projects/project/assets/${item.id}.meta`
    memory.files.set(contentPath, new Blob(['old bytes'], { type: 'image/png' }))
    item.content = { ...item.content, byteLength: 9 }
    memory.files.set(metaPath, JSON.stringify(createMediaFamilyDefinition().serializeMeta(item)))

    assetPersistenceService.configureLibrary({
      getAsset: (id) => (id === item.id ? item : undefined),
      hasDirectory: () => true,
      getSiblingItemNames: () => [],
      validateLibraryItemName: (name) => ({ ok: true, normalizedName: name }),
      addAsset: () => undefined,
      removeAssetInLock: async () => undefined,
    })

    let deleted = false
    vi.mocked(fileSystemService.writeFile).mockImplementation(async (path, data) => {
      memory.files.set(path, data)
      if (path === metaPath && !deleted) {
        deleted = true
        // 保存过程中删除该素材：删除先立墓碑、再删文件，随后 Meta 写入失败。
        await assetPersistenceService.deleteAssetFiles(item as never)
        throw new Error('素材已删除')
      }
    })

    await expect(
      assetPersistenceService.saveContent(item, {
        kind: 'binary',
        value: new Blob(['new bytes']),
      }),
    ).rejects.toThrow()

    // 回滚不能把删除前的正文/Meta 写回去，否则下次打开工程素材会复活。
    expect(memory.files.has(contentPath)).toBe(false)
    expect(memory.files.has(metaPath)).toBe(false)
  })

  it('removes newly written content when meta saving fails during import', async () => {
    const { file, item } = createMediaItem('clip.mp4')
    item.id = 'media_import_meta_fail'
    const contentPath = `projects/project/assets/${item.id}.mp4`
    const metaPath = `projects/project/assets/${item.id}.meta`

    vi.mocked(fileSystemService.writeFile).mockImplementation(async (path, data) => {
      if (path === metaPath) throw new Error('disk full')
      memory.files.set(path, data)
    })

    const result = await assetPersistenceService.saveMediaToProject(item, file)
    expect(result.success).toBe(false)
    expect(memory.files.has(contentPath)).toBe(false)
    expect(memory.files.has(metaPath)).toBe(false)
  })
})

describe('asset content read contract', () => {
  it('returns binary content with a null revision without caching it', async () => {
    const { file, item } = createMediaItem('still.png')
    item.id = 'media_read_binary'
    assetPersistenceService.configureLibrary({
      getAsset: (id) => (id === item.id ? item : undefined),
      hasDirectory: () => true,
      getSiblingItemNames: () => [],
      validateLibraryItemName: (name) => ({ ok: true, normalizedName: name }),
      addAsset: () => undefined,
      removeAssetInLock: async () => undefined,
    })
    await expect(assetPersistenceService.saveMediaToProject(item, file)).resolves.toMatchObject({
      success: true,
    })

    const first = await assetPersistenceService.readContent(item)
    const second = await assetPersistenceService.readContent(item)
    expect(first.revision).toBeNull()
    expect(second.revision).toBeNull()
    expect(first.byteLength).toBe(file.size)
    if (first.content.kind !== 'binary') throw new Error('媒体正文不是二进制')
    expect(await first.content.value.text()).toBe('original media bytes')
  })

  it('reads a newly written binary body on the next call', async () => {
    const { file, item } = createMediaItem('clip.mp4')
    item.id = 'media_read_binary_again'
    assetPersistenceService.configureLibrary({
      getAsset: (id) => (id === item.id ? item : undefined),
      hasDirectory: () => true,
      getSiblingItemNames: () => [],
      validateLibraryItemName: (name) => ({ ok: true, normalizedName: name }),
      addAsset: () => undefined,
      removeAssetInLock: async () => undefined,
    })
    await assetPersistenceService.saveMediaToProject(item, file)
    const contentPath = `projects/project/assets/${item.id}.mp4`
    memory.files.set(contentPath, new Blob(['外部替换']))

    const read = await assetPersistenceService.readContent(item)
    if (read.content.kind !== 'binary') throw new Error('媒体正文不是二进制')
    expect(await read.content.value.text()).toBe('外部替换')
    expect(read.byteLength).toBe(new TextEncoder().encode('外部替换').length)
  })
})

describe('media metadata parsing', () => {
  const family = createMediaFamilyDefinition()

  it('keeps known fields and drops a duration that is not a finite number', () => {
    const parsed = family.parseMetadata?.({
      mediaType: 'video',
      source: { type: 'user-selected' },
      duration: '120',
    })
    expect(parsed).toMatchObject({ mediaType: 'video', source: { type: 'user-selected' } })
    expect(parsed).not.toHaveProperty('duration')

    expect(
      family.parseMetadata?.({
        mediaType: 'video',
        source: { type: 'user-selected' },
        duration: -3,
      }),
    ).not.toHaveProperty('duration')
  })

  it('keeps a valid duration and drops malformed analysis results', () => {
    const parsed = family.parseMetadata?.({
      mediaType: 'audio',
      source: { type: 'user-selected' },
      duration: 96,
      indexing: 'done',
      musicAnalysis: ['bpm'],
      extraField: 'kept',
    })
    expect(parsed).toMatchObject({ mediaType: 'audio', duration: 96, extraField: 'kept' })
    expect(parsed).not.toHaveProperty('indexing')
    expect(parsed).not.toHaveProperty('musicAnalysis')
  })

  it('rejects structural metadata instead of casting it', () => {
    expect(() => family.parseMetadata?.({ mediaType: 'gif' })).toThrow('媒体 mediaType 无效')
    expect(() =>
      family.parseMetadata?.({ mediaType: 'video', source: { type: 'unknown' } }),
    ).toThrow('媒体 source 无效')
    expect(() =>
      family.parseMetadata?.({
        mediaType: 'video',
        source: { type: 'linked-file', handleId: 'h', size: 1, contentSha256: 'bad' },
      }),
    ).toThrow('媒体 source 无效')
    expect(() => family.parseMetadata?.('mediaType=video')).toThrow('媒体 metadata 必须是对象')
  })
})

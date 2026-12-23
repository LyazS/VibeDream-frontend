import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileSystemAccessAdapter } from '@/core/filesystem/adapters/FileSystemAccessAdapter'
import { OPFSAdapter } from '@/core/filesystem/adapters/OPFSAdapter'
import { FileSystemService } from '@/core/filesystem/core/FileSystemService'
import { openMaskSession } from '@/core/segmentation/session'
import { AssetPersistenceService } from '@/core/asset/persistence'
import { createMediaFamilyDefinition } from '@/core/asset/families/media'
import { MemoryDirectory } from './helpers/opfs'

let fs: FileSystemService
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({
  fileSystemService: new Proxy(
    {},
    {
      get(_, key) {
        const value = Reflect.get(fs, key)
        return typeof value === 'function' ? value.bind(fs) : value
      },
    },
  ),
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe.each(['OPFS', 'FileSystemAccess'])('mask files on %s', (mode) => {
  async function workspace() {
    const root = new MemoryDirectory()
    vi.stubGlobal('window', { showDirectoryPicker: vi.fn(), FileSystemDirectoryHandle: vi.fn() })
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('FileSystemFileHandle', { prototype: { createWritable: vi.fn() } })
    vi.stubGlobal('navigator', {
      storage: { getDirectory: async () => root },
      locks: {
        request: (_key: string, _options: unknown, run: (lock: object) => Promise<void>) => run({}),
      },
    })
    const adapter =
      mode === 'OPFS'
        ? new OPFSAdapter({ workspaceId: 'test' })
        : Object.assign(new FileSystemAccessAdapter(), {
            workspaceHandle: root,
            workspaceKey: 'disk:test',
          })
    fs = new FileSystemService(adapter)
    await fs.createDirectory('projects/p1')
    return { projectId: 'p1', workspaceKey: fs.workspaceKey, assertActive: vi.fn() }
  }

  function meta(id = 'm') {
    return JSON.stringify({
      kind: 'asset',
      schemaVersion: 1,
      id,
      name: 'M',
      parentDirectoryId: '',
      createdAt: '',
      updatedAt: '',
      family: 'media',
      format: 'media.mp4',
      content: { storageKind: 'binary', extension: '.mp4', byteLength: 100 },
      metadata: { mediaType: 'video', source: { type: 'user-selected' } },
    })
  }

  const mask = {
    id: 'first',
    name: 'First',
    type: 'portrait' as const,
    startFrame: 0,
    endFrame: 1,
    dataHash: '1'.repeat(64),
  }

  it.each(['video', 'image'])(
    'merges %s mask edits with concurrent saves and rejects stale changes',
    async (mediaType) => {
      await workspace()
      const service = new AssetPersistenceService()
      await service.initialize('p1')
      const context = service.captureContext()
      const path = 'projects/p1/assets/m.meta'
      await fs.createDirectory('projects/p1/assets')
      const data = JSON.parse(meta())
      data.metadata.mediaType = mediaType
      if (mediaType === 'image') {
        data.format = 'media.png'
        data.content.extension = '.png'
      }
      await fs.writeFile(path, JSON.stringify(data))
      const family = createMediaFamilyDefinition()
      const asset = family.hydrateAsset(data)
      const stale = family.hydrateAsset(data)
      const disk = async () => JSON.parse(await fs.readFile(path))
      const renamed = { ...mask, name: 'Renamed' }
      await service.commitSubjectMask(asset, context, undefined, mask)
      expect(await service.saveMeta(stale)).toBe(true)
      expect(family.hydrateAsset(await disk()).metadata?.subjectMasks).toEqual([mask])
      await expect(service.commitSubjectMask(stale, context, undefined, mask)).rejects.toThrow(
        '冲突',
      )
      vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(Error('disk full'))
      await expect(service.commitSubjectMask(asset, context, mask, renamed)).rejects.toThrow(
        'disk full',
      )
      expect(asset.metadata?.subjectMasks).toEqual([mask])
      const other = { ...mask, id: 'other' }
      await Promise.all([
        service.commitSubjectMask(stale, context, undefined, other),
        service.commitSubjectMask(asset, context, mask, renamed),
      ])
      expect((await disk()).metadata.subjectMasks).toEqual([renamed, other])
      expect(family.serializeMeta(asset).metadata?.subjectMasks).toEqual([renamed, other])
      await service.commitSubjectMask(asset, context, renamed, undefined)
      expect((await disk()).metadata.subjectMasks).toEqual([other])
      if (mediaType === 'image')
        await expect(
          service.commitSubjectMask(asset, context, other, { ...other, endFrame: 2 }),
        ).rejects.toThrow()
      await service.initialize('p2')
      await expect(service.commitSubjectMask(asset, context, other, undefined)).rejects.toThrow(
        '切换',
      )
    },
  )

  it('reclaims only recognized unreferenced masks and drafts after a complete scan', async () => {
    await workspace()
    const data = JSON.parse(meta())
    const path = 'projects/p1/assets/m.meta'
    await fs.createDirectory('projects/p1/assets')
    const dir = fs.paths.getSegmentationDirPath('p1')
    await fs.createDirectory(dir)
    const live = fs.paths.getSubjectMaskPath('p1', 'm', mask.dataHash)
    const stale = fs.paths.getSubjectMaskPath('p1', 'other', mask.dataHash)
    const draft = fs.paths.newMaskDraftPath('p1')
    const foreign = dir + '/other.webm'
    for (const file of [live, stale, draft, foreign]) await fs.writeFile(file, 'test')
    for (const masks of [[{ ...mask, version: 2 }], [mask]]) {
      data.metadata.subjectMasks = masks
      await fs.writeFile(path, JSON.stringify(data))
      const close = await openMaskSession('p1')
      await close?.()
      expect(await fs.fileExists(stale)).toBe(masks[0] !== mask)
      expect(await fs.fileExists(draft)).toBe(masks[0] !== mask)
      expect(await fs.fileExists(live)).toBe(true)
      expect(await fs.fileExists(foreign)).toBe(true)
    }
  })

  it('aborts a queued stream if the workspace changes before close', async () => {
    const context = await workspace()
    const path = 'projects/p1/temp'
    await fs.writeFile(path, 'original')
    await expect(
      fs.writeStream(
        path,
        async (write) => {
          await write(0, new Uint8Array([1]))
          context.assertActive.mockImplementation(() => {
            throw Error('切换')
          })
        },
        context,
      ),
    ).rejects.toThrow('切换')
    expect(await fs.readFile(path)).toBe('original')
  })
})

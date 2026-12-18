import { times } from './helpers/tracking'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileSystemAccessAdapter } from '@/core/filesystem/adapters/FileSystemAccessAdapter'
import { OPFSAdapter } from '@/core/filesystem/adapters/OPFSAdapter'
import { FileSystemService } from '@/core/filesystem/core/FileSystemService'
import { openTrackingSession } from '@/core/tracking/session'
import { readSubjectTrack, writeSubjectTrack } from '@/core/tracking/storage'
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

describe.each(['OPFS', 'FileSystemAccess'])('tracking files on %s', (mode) => {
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

  const draft = {
    id: 'a',
    name: 'A',
    frames: {
      4: { box: [5, 4, 10, 10] as [number, number, number, number], score: 1, confirmed: true },
    },
  }
  function meta(tracks: unknown, id = 'm') {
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
      metadata: { mediaType: 'video', source: { type: 'user-selected' }, subjectTracks: tracks },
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
      const data = JSON.parse(meta(undefined))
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
      const track =
        mediaType === 'video' ? await writeSubjectTrack(context, 'm', draft, times) : undefined
      await Promise.all([
        service.commitSubjectMask(asset, context, undefined, mask),
        track && service.commitSubjectTrack(stale, context, undefined, track),
      ])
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
      if (track) expect((await disk()).metadata.subjectTracks).toEqual([track])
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
    const data = JSON.parse(meta(undefined))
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
      const close = await openTrackingSession('p1')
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

  it('serializes track commits with metadata updates, rejects conflicts and publishes only after success', async () => {
    await workspace()
    const service = new AssetPersistenceService()
    await service.initialize('p1')
    const context = service.captureContext()
    const track = await writeSubjectTrack(context, 'm', draft, times)
    const family = createMediaFamilyDefinition()
    const asset = family.hydrateAsset(JSON.parse(meta([track])))
    expect(family.serializeMeta(asset).metadata?.subjectTracks).toEqual([track])
    const path = 'projects/p1/assets/m.meta'
    await fs.createDirectory('projects/p1/assets')
    await fs.writeFile(path, meta([track]))
    const disk = async () => JSON.parse(await fs.readFile(path))
    const commit = (name: string) =>
      service.commitSubjectTrack(asset, context, track, { ...track, name })
    vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(Error('disk full'))
    await expect(commit('lost')).rejects.toThrow('disk full')
    expect(asset.metadata?.subjectTracks).toEqual([track])
    expect((await disk()).metadata.subjectTracks).toEqual([track])
    asset.name = 'Renamed video'
    const sibling = { ...track, id: 'sibling' }
    const results = await Promise.allSettled([
      service.saveMeta(asset),
      commit('winner'),
      commit('stale'),
      service.commitSubjectTrack(asset, context, undefined, sibling),
      service.saveMeta(asset),
    ])
    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled',
    ])
    const latest = await disk()
    expect(Object.keys(latest.metadata.subjectTracks[0]).sort()).toEqual([
      'count',
      'dataHash',
      'endUs',
      'id',
      'name',
      'reviewCount',
      'startUs',
    ])
    expect(latest.name).toBe('Renamed video')
    expect(latest.metadata.subjectTracks).toEqual([{ ...track, name: 'winner' }, sibling])
    expect(asset.metadata?.subjectTracks).toEqual(latest.metadata.subjectTracks)
    latest.metadata.subjectTracks[0].name = 'different tab'
    latest.metadata.indexing = { status: 'ready' }
    await fs.writeFile(path, JSON.stringify(latest))
    const remove = (original: typeof track) =>
      service.commitSubjectTrack(asset, context, original, undefined)
    await expect(remove({ ...track, name: 'winner' })).rejects.toThrow('冲突')
    await remove(sibling)
    expect((await disk()).metadata).toMatchObject({
      indexing: { status: 'ready' },
      subjectTracks: [{ name: 'different tab' }],
    })
    await service.initialize('p2')
    await expect(remove({ ...track, name: 'different tab' })).rejects.toThrow('切换')
  })

  it('shares binaries within a media item and reclaims identical data independently across items', async () => {
    const context = await workspace()
    const track = await writeSubjectTrack(context, 'm', draft, times)
    const path = fs.paths.getTrackingDataPath('p1', 'm', track.dataHash)
    expect((await fs.readFileAsBlob(path)).size).toBe(57)
    const extra = fs.paths.getTrackingDataPath('p1', 'm', 'c'.repeat(64))
    const userFile = 'projects/p1/tracking/notes.bin'
    await fs.writeFile(extra, 'unused')
    await fs.writeFile(userFile, 'user')
    await fs.createDirectory('projects/p1/assets')
    await fs.writeFile('projects/p1/assets/m.meta', meta([track, { ...track, id: 'b' }]))
    const reads = vi.spyOn(fs, 'readFileAsBlob')
    const release = await openTrackingSession('p1')
    expect(reads.mock.calls.map(([path]) => path)).toEqual([extra])
    expect(await fs.fileExists(extra)).toBe(false)
    expect(await fs.fileExists(userFile)).toBe(true)
    expect((await readSubjectTrack(context, 'm', track, times)).frames).toEqual(draft.frames)
    await release!()
    const otherId = 'media_other-1'
    const other = await writeSubjectTrack(context, otherId, draft, times)
    expect(other.dataHash).toBe(track.dataHash)
    const otherPath = `projects/p1/tracking/${otherId}-${track.dataHash}.bin`
    expect(await fs.fileExists(otherPath)).toBe(true)
    const otherMeta = fs.paths.getAssetMetaPath('p1', otherId)
    await fs.writeFile(otherMeta, meta([other], otherId))
    await fs.deleteFile('projects/p1/assets/m.meta')
    const second = await openTrackingSession('p1')
    expect(await fs.fileExists(path)).toBe(false)
    expect((await readSubjectTrack(context, otherId, other, times)).frames).toEqual(draft.frames)
    await second?.()
    await fs.deleteFile(otherMeta)
    const last = await openTrackingSession('p1')
    expect(await fs.fileExists(otherPath)).toBe(false)
    await last?.()
    await fs.deleteDirectory('projects/p1', true)
    expect(await fs.directoryExists('projects/p1/tracking')).toBe(false)
  })

  it('isolates legacy descriptors while preserving their files and allowing new tracks', async () => {
    await workspace()
    const service = new AssetPersistenceService()
    await service.initialize('p1')
    const context = service.captureContext()
    const current = await writeSubjectTrack(context, 'm', draft, times)
    const legacy = {
      id: 'old',
      name: 'Old',
      start: 0,
      end: 1,
      count: 1,
      reviewCount: 0,
      dataHash: 'a'.repeat(64),
    }
    const path = fs.paths.getTrackingDataPath('p1', 'm', legacy.dataHash)
    const raw = meta([legacy, current])
    await fs.createDirectory('projects/p1/assets')
    await fs.writeFile('projects/p1/assets/m.meta', raw)
    await fs.writeFile(path, 'legacy')
    const orphan = fs.paths.getTrackingDataPath('p1', 'm', 'b'.repeat(64))
    await fs.writeFile(orphan, new Blob(['LCTR', new Uint8Array([1, 0, 30, 0])]))
    const asset = createMediaFamilyDefinition().hydrateAsset(JSON.parse(raw))
    expect(asset.mediaType).toBe('video')
    expect(asset.metadata?.subjectTracks).toEqual([current])
    const next = { ...current, id: 'new' }
    await service.commitSubjectTrack(asset, context, undefined, next)
    await service.saveMeta(asset)
    const disk = JSON.parse(await fs.readFile('projects/p1/assets/m.meta'))
    expect(disk.metadata.subjectTracks).toContainEqual(legacy)
    expect(asset.metadata?.subjectTracks).toEqual([current, next])
    const close = await openTrackingSession('p1')
    await close?.()
    expect(await fs.fileExists(orphan)).toBe(true)
    expect(await fs.fileExists(path)).toBe(true)
  })

  it('leaves binaries intact if the asset scan is incomplete, malformed or cannot be locked', async () => {
    const context = await workspace()
    const track = await writeSubjectTrack(context, 'm', draft, times)
    const path = fs.paths.getTrackingDataPath('p1', 'm', track.dataHash)
    const reopen = async () => {
      const release = await openTrackingSession('p1')
      await release?.()
      expect(await fs.fileExists(path)).toBe(true)
    }
    await reopen()
    await fs.createDirectory('projects/p1/assets')
    for (const text of ['', '{', meta([{ frames: {} }]), meta([{ ...track, dataHash: 'bad' }])]) {
      await fs.writeFile('projects/p1/assets/m.meta', text)
      await reopen()
    }
    vi.stubGlobal('navigator', { ...navigator, locks: undefined })
    await fs.writeFile('projects/p1/assets/m.meta', meta([]))
    await reopen()
  })
})

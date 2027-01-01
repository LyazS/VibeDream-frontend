import { afterEach, expect, it, vi } from 'vitest'
import { assetFiles, type FileOperationContext } from '@/core/asset/files'
import { assetRegistry } from '@/core/asset/registryInstance'

vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => store }))
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))

const folder = (id: string, parentId: string | null, childDirIds: string[] = []) => ({
  id,
  name: id,
  parentId,
  childDirIds,
  type: id === 'fx' ? 'custom-effect' : 'base',
})
const directories = new Map([
  ['root', folder('root', null, ['source', 'dest', 'other'])],
  ['source', folder('source', 'root', ['fx'])],
  ['fx', folder('fx', 'source')],
  ['dest', folder('dest', 'root')],
  ['other', folder('other', 'root')],
])
const video = (id: string, parentDirectoryId: string) => ({
  id,
  name: id + '.mp4',
  parentDirectoryId,
  family: 'media',
  format: 'media.mp4',
})
const assets = new Map<string, ReturnType<typeof video>>()
const members = new Map<string, string[]>()
function populate(folder: string, count: number) {
  const ids = Array.from({ length: count }, (_, i) => folder + i)
  members.set(folder, ids)
  for (const id of ids) assets.set(id, video(id, folder))
  return ids
}
const clip = (i: number) => ({
  id: 'c' + i,
  trackId: 't',
  timeRange: { timelineStartTime: i * 2, timelineEndTime: i * 2 + 1 },
})
const store = {
  directories,
  getDirectory: (id: string) => directories.get(id),
  getAsset: vi.fn((id: string) => assets.get(id)),
  getAssetIdsInDirectory: vi.fn((id: string) => members.get(id) ?? []),
  getAllAssets: vi.fn(() => {
    throw Error('unexpected full library traversal')
  }),
  moveLibraryItemsWithHistory: vi.fn(async (_items: unknown, _target: string, verify: () => void) =>
    verify(),
  ),
  getHistorySummary: vi.fn(() => ({ commands: [] })),
  timelineItems: [] as (ReturnType<typeof clip> & { mediaItemId: string })[],
  customEffectItems: [] as (ReturnType<typeof clip> & { effectDirectoryId: string })[],
  getTrack: vi.fn(() => ({ name: 'V' })),
  deleteDirectory: vi.fn(async (_id: string, guard: { beforeCommit(): void }) => {
    guard.beforeCommit()
    return { success: true, deletedMediaIds: [...assets.keys()] }
  }),
}
const allow = vi.fn((_op: string, _path: string) => true)
const host = { store, assertActive() {}, allow } as unknown as FileOperationContext

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  assets.clear()
  members.clear()
  store.timelineItems = []
  store.customEffectItems = []
  directories.set('dest', folder('dest', 'root'))
})

it('checks 50 source and destination paths twice without describing any of 10000 assets', async () => {
  const describe = vi.spyOn(assetRegistry, 'capabilitiesFor')
  const paths = populate('source', 50).map((id) => '/source/' + id + '.mp4')
  populate('other', 9950)
  const result = await assetFiles.move(host, paths, '/dest')
  expect(result).toMatchObject({
    moved: paths.map((from) => ({ from, to: from.replace('/source/', '/dest/') })),
  })
  expect(store.getAssetIdsInDirectory.mock.calls).toEqual([['source'], ['source']])
  expect(store.getAsset).toHaveBeenCalledTimes(100)
  expect(describe).not.toHaveBeenCalled()
  expect(allow).toHaveBeenCalledTimes(200)
  expect(store.getHistorySummary).not.toHaveBeenCalled()
  expect(result).not.toHaveProperty('historyDescription')
  expect(store.getAllAssets).not.toHaveBeenCalled()
})

it.each(['source', 'destination', 'permission'] as const)(
  'rechecks %s on a batch move',
  async (change) => {
    populate('source', 2)
    let revoked = false
    store.moveLibraryItemsWithHistory.mockImplementationOnce(async (_items, _id, verify) => {
      if (change === 'source') assets.set('source1', video('source1', 'source'))
      if (change === 'destination') directories.set('dest', folder('dest', 'root'))
      revoked = true
      verify()
    })
    const fs = {
      ...host,
      allow: (_op: string, path: string) => !revoked || path !== '/dest/source0.mp4',
    }
    await expect(
      assetFiles.move(fs, ['/source/source0.mp4', '/source/source1.mp4'], '/dest'),
    ).rejects.toMatchObject({
      code:
        change === 'source'
          ? 'state_mismatch'
          : change === 'destination'
            ? 'directory_not_found'
            : 'permission_denied',
    })
  },
)

it('checks newly added descendants just before moving a directory and rejects denied destinations', async () => {
  populate('other', 100)
  store.moveLibraryItemsWithHistory.mockImplementationOnce(async (_items, _id, verify) => {
    populate('fx', 1)
    verify()
  })
  const fs = { ...host, allow: (_op: string, path: string) => path !== '/dest/source/fx/fx0.mp4' }
  await expect(assetFiles.move(fs, ['/source'], '/dest')).rejects.toMatchObject({
    code: 'permission_denied',
  })
  expect(store.getAssetIdsInDirectory).not.toHaveBeenCalledWith('other')
})

it('counts 10000 timeline references in one pass and only looks up tracks for the first 20 preview rows', async () => {
  const ids = populate('source', 100)
  let visits = 0
  store.timelineItems = Array.from({ length: 10000 }, (_, i) => ({
    ...clip(i),
    get mediaItemId() {
      visits++
      return ids[99 - (i % 100)]!
    },
  }))
  const preview = await assetFiles.remove(host, '/source')
  expect(preview).toMatchObject({
    preview: {
      remainingItems: 82,
      timelineRefs: {
        count: 10000,
        items: Array.from({ length: 20 }, (_, i) => {
          const start = (99 + 100 * i) * 2
          return { track: 'V', start, stop: start + 1 }
        }),
      },
    },
  })
  expect(visits).toBe(10000)
  expect(store.getTrack).toHaveBeenCalledTimes(20)
  expect(store.getAssetIdsInDirectory.mock.calls).toEqual([['source'], ['fx']])
  store.getAssetIdsInDirectory.mockClear()
  visits = 0
  store.getTrack.mockClear()
  await expect(
    assetFiles.remove(host, '/source', { confirm: true, recursive: true }),
  ).resolves.toMatchObject({ removedTimelineClips: 10000 })
  expect(visits).toBe(10000)
  expect(store.getTrack).not.toHaveBeenCalled()
  expect(store.getAssetIdsInDirectory.mock.calls).toEqual([['source'], ['fx'], ['source'], ['fx']])
})

it('rechecks write permission on descendants added between delete preflight and commit', async () => {
  populate('source', 1)
  store.deleteDirectory.mockImplementationOnce(async (_id, guard) => {
    populate('fx', 1)
    guard.beforeCommit()
    throw Error('unexpected delete')
  })
  const fs = {
    ...host,
    allow: (op: string, path: string) => op === 'list' || path !== '/source/fx/fx0.mp4',
  }
  await expect(
    assetFiles.remove(fs, '/source', { confirm: true, recursive: true }),
  ).rejects.toMatchObject({ code: 'permission_denied' })
  await expect(assetFiles.remove(fs, '/source')).resolves.toMatchObject({ preview: { assets: 2 } })
})

it('previews effect references without counting them as removed media clips', async () => {
  populate('source', 1)
  store.timelineItems = [{ ...clip(1), mediaItemId: 'source0' }]
  store.customEffectItems = [{ ...clip(2), effectDirectoryId: 'fx' }]
  await expect(assetFiles.remove(host, '/source')).resolves.toMatchObject({
    preview: {
      timelineRefs: {
        count: 2,
        items: [
          { start: 2, stop: 3 },
          { start: 4, stop: 5 },
        ],
      },
    },
  })
  await expect(
    assetFiles.remove(host, '/source', { confirm: true, recursive: true }),
  ).resolves.toMatchObject({
    removedTimelineClips: 1,
    warning: expect.stringContaining('效果包'),
  })
})

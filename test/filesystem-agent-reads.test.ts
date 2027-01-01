import { afterEach, expect, it, vi } from 'vitest'
import { glob, grep, stat } from '@/core/agent/ptc/modules/catalog'
import { assetFiles } from '@/core/asset/files'
import { encodeNpy } from '@/core/asset/files/npy'
import { assetPersistenceService } from '@/core/asset/persistence'
import type { UnifiedLibraryAssetData } from '@/core/asset/types'
import { createBinaryLibraryAssetData } from '@/core/binary-assets/types'
import { createTextLibraryAssetData } from '@/core/text-assets/types'

vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => store }))
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))

const root = { id: 'root', name: 'root', type: 'base', parentId: null, childDirIds: ['fx'] }
const fx = { id: 'fx', name: 'fx', type: 'custom-effect', parentId: 'root', childDirIds: [] }
const assets = new Map<string, UnifiedLibraryAssetData>()
const store = {
  directories: new Map<string, typeof root | typeof fx>([
    [root.id, root],
    [fx.id, fx],
  ]),
  getAllAssets: vi.fn(() => [...assets.values()]),
  getAssetIdsInDirectory: vi.fn((id: string) =>
    [...assets.values()].filter((asset) => asset.parentDirectoryId === id).map((asset) => asset.id),
  ),
  getAsset: (id: string) => assets.get(id),
  ensureTextContent: vi.fn(),
  ensureMediaReady: vi.fn(),
}
const fs = {
  store,
  signal: new AbortController().signal,
  workspace: { assertActive() {} },
  allow: (_op: string, path: string) => !path.includes('hidden'),
  memory: () => Infinity,
} as unknown as Parameters<typeof glob>[0]

function add(name: string, parent = 'root') {
  const asset = createTextLibraryAssetData(name, name, '.js', parent)
  assets.set(asset.id, asset)
  return asset
}
afterEach(() => {
  assets.clear()
  fx.name = 'fx'
  fx.type = 'custom-effect'
  vi.resetAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the paths and ownership seen by glob across a batch yield without rescanning the library', async () => {
  add('main.js', 'fx')
  add('hidden.js')
  for (let i = 0; i < 130; i++) add(i + '.js')
  const pending = glob(fs, '**/main.js')
  fx.name = 'renamed'
  add('unrelated.js')
  expect(await pending).toEqual({
    entries: [{ kind: 'file', path: '/fx/main.js', family: 'text', owner: 'custom-effect' }],
    truncated: false,
  })
  expect(store.getAllAssets).not.toHaveBeenCalled()
  expect(store.getAssetIdsInDirectory).toHaveBeenCalledTimes(2)
  expect((await glob(fs, 'hidden.js')).entries).toEqual([])
})

it('uses the canonical root for matching and only visits the requested directory', async () => {
  fx.name = 'İ'
  add('main.js', 'fx')
  add('helper.js', 'fx')
  add('unrelated.js')
  const get = vi.spyOn(store, 'getAsset')
  const result = await glob(fs, 'main.js', { path: '/i\u0307' })
  expect(result.entries).toEqual([
    { path: '/İ/main.js', kind: 'file', family: 'text', owner: 'custom-effect' },
  ])
  expect(store.getAssetIdsInDirectory.mock.calls).toEqual([['fx']])
  expect(get).toHaveBeenCalledTimes(2)
  expect(store.getAllAssets).not.toHaveBeenCalled()
})

it('reads each listed text by ID with checks before and after the read', async () => {
  for (let i = 0; i < 1000; i++) add(i + '.js', 'fx')
  add('other.js')
  const get = vi.spyOn(store, 'getAsset')
  store.ensureTextContent.mockResolvedValue({ success: true, content: 'unchanged', revision: 'r' })
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: unknown) => void
      postMessage() {
        this.onmessage?.({ data: { count: 0, more: false } })
      }
      terminate() {}
    },
  )
  const result = await grep(fs, 'absent', { path: '/fx', outputMode: 'count' })
  expect(result.scanned).toMatchObject({ files: 1000, skipped: [] })
  expect(store.getAllAssets).not.toHaveBeenCalled()
  expect(store.getAssetIdsInDirectory.mock.calls).toEqual([['fx']])
  expect(get).toHaveBeenCalledTimes(3000)
})

it('resolves the current occupant of a path when a listed asset moves before reading', async () => {
  const original = add('a.js')
  const { items } = await assetFiles.scan(fs, '/')
  const listed = items.find((item) => item.kind === 'file')
  if (!listed) throw Error('expected a file')
  original.name = 'moved.js'
  const replacement = add('new.js')
  replacement.name = 'a.js'
  store.ensureTextContent.mockResolvedValue({ success: true, content: 'new', revision: 'r' })
  const result = await assetFiles.readSource(fs, listed.path, { assetId: listed.assetId })
  expect(store.ensureTextContent).toHaveBeenCalledExactlyOnceWith(replacement.id, fs.signal)
  expect(result.content).toBe('new')
})

it('keeps observed grep matches when another file disappears, with read and list authorization', async () => {
  add('a.js')
  add('b.js')
  add('hidden.js')
  add('private.js')
  store.ensureTextContent.mockImplementationOnce(async () => {
    assets.delete('b.js')
    return { success: true, content: 'x', revision: 'r' }
  })
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: unknown) => void
      postMessage() {
        this.onmessage?.({ data: { hits: [{ line: 1, text: 'x' }], more: false } })
      }
      terminate() {}
    },
  )
  const result = await grep(
    {
      ...fs,
      allow: (op, path) => fs.allow(op, path) && !(op === 'read' && path === '/private.js'),
    },
    'x',
  )
  expect(result.matches).toEqual([{ path: '/a.js', line: 1, text: 'x' }])
  expect(result.scanned.skipped.map(({ path }) => path)).toEqual(['/b.js', '/private.js'])
  expect(store.ensureTextContent).toHaveBeenCalledOnce()
})

it.each(['rename', 'hidden', 'replace', 'execute'])(
  'publishes text only for the authorized original asset and keeps executable paths fixed (%s)',
  async (change) => {
    const asset = add('a.js')
    store.ensureTextContent.mockImplementationOnce(async () => {
      if (change === 'replace') add('a.js')
      else asset.name = change === 'hidden' ? 'hidden.js' : 'moved.js'
      return { success: true, content: 'original', revision: 'r' }
    })
    if (change === 'execute') {
      await expect(assetFiles.script(fs, '/a.js')).rejects.toMatchObject({ code: 'state_mismatch' })
      return
    }
    const pending = assetFiles.readText(fs, '/a.js')
    if (change === 'rename')
      await expect(pending).resolves.toMatchObject({
        path: '/a.js',
        content: 'original',
        revision: 'r',
      })
    else
      await expect(pending).rejects.toMatchObject({
        code: change === 'hidden' ? 'permission_denied' : 'state_mismatch',
      })
  },
)

it.each(['rename', 'cancel'])(
  'checks array access before copying and publishing (%s)',
  async (change) => {
    const metadata = { dtype: 'uint8' as const, shape: [1] }
    const input = { ...metadata, data: new Uint8Array([7]) }
    const value = new Blob([await encodeNpy(input)])
    const asset = createBinaryLibraryAssetData({
      id: 'id',
      name: 'x.npy',
      parentDirectoryId: 'root',
      format: 'binary.npy',
      createdAt: 'a',
      updatedAt: 'b',
      content: { storageKind: 'binary', extension: '.npy', byteLength: value.size },
      metadata,
    })
    assets.set(asset.id, asset)
    expect(stat(fs, '/x.npy')).toMatchObject({ updatedAt: 'b', array: metadata })
    expect(store.getAllAssets).not.toHaveBeenCalled()
    expect(store.getAssetIdsInDirectory).toHaveBeenCalledExactlyOnceWith('root')
    vi.spyOn(assetPersistenceService, 'readContent').mockResolvedValue({
      content: { kind: 'binary', value },
      revision: null,
      byteLength: value.size,
    })
    const controller = new AbortController()
    const copy = vi.spyOn(value, 'arrayBuffer')
    const pending = assetFiles.readArray({ ...fs, signal: controller.signal }, '/x.npy')
    if (change === 'cancel') {
      controller.abort()
      await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
      expect(copy).not.toHaveBeenCalled()
    } else {
      asset.name = 'moved.npy'
      await expect(pending).resolves.toEqual(input)
    }
  },
)

it('refuses to execute a script which became an effect module without a path change', async () => {
  fx.type = 'base'
  add('a.js', 'fx')
  store.ensureTextContent.mockImplementationOnce(async () => {
    fx.type = 'custom-effect'
    return { success: true, content: 'foo()', revision: 'r' }
  })
  await expect(assetFiles.script(fs, '/fx/a.js')).rejects.toMatchObject({
    code: 'permission_denied',
  })
})

it.each(['relink', 'deleted', 'cancel', 'unrelated'] as const)(
  'resolves a frame once and checks registration and cancellation after preparation (%s)',
  async (change) => {
    const asset = {
      id: 'a',
      name: 'a.mp4',
      mediaType: 'video',
      family: 'media',
      format: 'media.mp4',
      parentDirectoryId: 'root',
      source: {},
      mediaStatus: 'pending',
      runtime: { bunny: { originalWidth: 1, originalHeight: 1 } },
      duration: 10,
    }
    assets.set(asset.id, asset as unknown as UnifiedLibraryAssetData)
    const controller = new AbortController()
    const signal = controller.signal
    store.ensureMediaReady.mockImplementationOnce(async () => {
      if (change === 'relink') asset.source = {}
      if (change === 'deleted') assets.delete(asset.id)
      if (change === 'cancel') controller.abort()
      if (change === 'unrelated') add('unrelated.js')
      asset.mediaStatus = 'ready'
    })
    const read = assetFiles.frame({ ...fs, signal }, '/a.mp4', 10)
    await expect(read).rejects.toMatchObject({
      code:
        change === 'deleted'
          ? 'state_mismatch'
          : change === 'cancel'
            ? 'cancelled'
            : 'time_out_of_range',
    })
    expect(store.ensureMediaReady).toHaveBeenCalledExactlyOnceWith('a', signal)
    expect(store.getAllAssets).not.toHaveBeenCalled()
    expect(store.getAssetIdsInDirectory).toHaveBeenCalledExactlyOnceWith('root')
  },
)

it('rejects an already decoded frame when the original file becomes unavailable', async () => {
  const asset = {
    id: 'photo',
    name: 'photo.png',
    parentDirectoryId: 'root',
    mediaType: 'image',
    family: 'media',
    format: 'media.png',
    mediaStatus: 'ready',
    runtime: { bunny: { originalWidth: 1, originalHeight: 1, imageClip: {} } },
  }
  assets.set(asset.id, asset as unknown as UnifiedLibraryAssetData)
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) }
      }
    },
  )
  const pending = assetFiles.frame(fs, '/photo.png')
  asset.mediaStatus = 'missing'
  await expect(pending).rejects.toMatchObject({ code: 'not_ready' })
  expect(store.ensureMediaReady).not.toHaveBeenCalled()
})

it('slices text by line without allocating line arrays and preserves all original delimiters', async () => {
  add('a.js')
  for (const text of [
    '',
    'a',
    '\n',
    '\r\n',
    'one\ntwo\r\n\rthree',
    '\rfoo\n\rbar\r\n',
    'a\r\nb\r\n',
  ]) {
    const lines = text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? []
    store.ensureTextContent.mockResolvedValue({ success: true, content: text, revision: 'v' })
    for (let offset = 1; offset <= lines.length + 2; offset++) {
      for (const limit of [1, 2, Number.MAX_SAFE_INTEGER]) {
        const page = lines.slice(offset - 1, offset - 1 + limit)
        expect(await assetFiles.readText(fs, '/a.js', { offset, limit })).toMatchObject({
          content: page.join(''),
          totalLines: lines.length,
          truncated: page.length < lines.length,
        })
      }
    }
  }
  store.ensureTextContent.mockResolvedValue({
    success: true,
    content: '\n'.repeat(1024 ** 2),
    revision: 'v',
  })
  await expect(assetFiles.readText(fs, '/a.js', { limit: 1 })).resolves.toMatchObject({
    content: '\n',
    totalLines: 1024 ** 2,
    truncated: true,
  })
})

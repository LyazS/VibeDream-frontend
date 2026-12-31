import { beforeEach, describe, expect, it, vi } from 'vitest'
import { assetRegistry } from '@/core/asset/registryInstance'
import { createAssetFileInput } from '@/core/asset/registry'
import { assetPersistenceService } from '@/core/asset/persistence'
import { isBinaryAsset, type UnifiedLibraryAssetData } from '@/core/asset/types'
import { MediaItemLoader } from '@/core/managers/media/MediaItemLoader'
import { parseCubeLut } from '@/core/lut-assets/cube'
import { parseLutMetadata } from '@/core/lut-assets/types'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'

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

const CUBE_2X2X2 = `TITLE "Test Look"
LUT_3D_SIZE 2
DOMAIN_MIN 0 0 0
DOMAIN_MAX 1 1 1
0 0 0
0 0 1
0 1 0
0 1 1
1 0 0
1 0 1
1 1 0
1 1 1
`

const CUBE_1D = `LUT_1D_SIZE 3
0 0 0
0.5 0.5 0.5
1 1 1
`

function createCubeFile(content: string, name = 'look.cube'): File {
  return new File([content], name, { type: 'text/plain' })
}

beforeEach(async () => {
  vi.clearAllMocks()
  memory.files.clear()
  memory.directories.clear()
  await assetPersistenceService.initialize('project')
})

describe('cube LUT parsing', () => {
  it('parses a 3D cube with title and domain', () => {
    const metadata = parseCubeLut(new TextEncoder().encode(CUBE_2X2X2))
    expect(metadata).toEqual({
      format: 'cube',
      lutType: '3d',
      size: 2,
      title: 'Test Look',
      domainMin: [0, 0, 0],
      domainMax: [1, 1, 1],
    })
    expect(parseLutMetadata(metadata)).toEqual(metadata)
  })

  it('parses a 1D cube', () => {
    const metadata = parseCubeLut(new TextEncoder().encode(CUBE_1D))
    expect(metadata).toMatchObject({ lutType: '1d', size: 3 })
  })

  it('rejects missing sizes, wrong data counts and invalid UTF-8', () => {
    expect(() => parseCubeLut(new TextEncoder().encode('0 0 0\n'))).toThrow(
      'LUT 缺少 LUT_3D_SIZE 或 LUT_1D_SIZE',
    )
    expect(() => parseCubeLut(new TextEncoder().encode('LUT_3D_SIZE 2\n0 0 0\n'))).toThrow(
      'LUT 数据行数不匹配: 期望 8，实际 1',
    )
    expect(() => parseCubeLut(new Uint8Array([0xff, 0xfe, 0xfd]))).toThrow(
      'LUT 文件不是有效的 UTF-8 文本',
    )
  })
})

describe('LUT asset registration and import', () => {
  it('resolves .cube as a binary asset and exposes package.file', async () => {
    const result = await assetRegistry.resolveByFile(
      createAssetFileInput(createCubeFile(CUBE_2X2X2)),
    )
    expect(result.status).toBe('resolved')
    if (result.status !== 'resolved') return
    expect(result.value.format.id).toBe('binary.cube')
    expect(result.value.family.family).toBe('binary')
    expect(
      assetRegistry.supports({ family: 'binary', format: 'binary.cube' }, 'package.file'),
    ).toBe(true)
  })

  it('imports the LUT and persists its metadata in the shared Meta envelope', async () => {
    const added: UnifiedLibraryAssetData[] = []
    const root = { name: 'root', parentId: null }
    assetPersistenceService.configureLibrary({
      getAsset: (id) => added.find((asset) => asset.id === id),
      getDirectory: (id) => (id === 'dir_root' ? root : undefined),
      getSiblingItemNames: () => [],
      validateLibraryItemName: (name) => ({ ok: true, normalizedName: name }),
      addAsset: (asset) => {
        added.push(asset)
      },
      removeAssetInLock: async (id) => {
        const index = added.findIndex((asset) => asset.id === id)
        if (index >= 0) added.splice(index, 1)
      },
    })

    const asset = await assetPersistenceService.importFile({
      file: createCubeFile(CUBE_2X2X2),
      targetDirectoryId: 'dir_root',
    })

    expect(asset).toMatchObject({
      family: 'binary',
      format: 'binary.cube',
      name: 'look.cube',
      content: { storageKind: 'binary', extension: '.cube' },
      metadata: { format: 'cube', lutType: '3d', size: 2, title: 'Test Look' },
    })
    expect(added).toHaveLength(1)

    const metaPath = `projects/project/assets/${asset.id}.meta`
    const meta = JSON.parse(await fileSystemService.readFile(metaPath))
    expect(meta).toMatchObject({
      kind: 'asset',
      family: 'binary',
      format: 'binary.cube',
      content: { storageKind: 'binary', extension: '.cube' },
      metadata: { format: 'cube', lutType: '3d', size: 2, title: 'Test Look' },
    })
    expect(memory.files.has(`projects/project/assets/${asset.id}.cube`)).toBe(true)

    const [restored] = await new MediaItemLoader().loadAssetsFromMeta('project')
    expect(isBinaryAsset(restored)).toBe(true)
    if (!isBinaryAsset(restored)) return
    expect(restored).toMatchObject({
      id: asset.id,
      family: 'binary',
      format: 'binary.cube',
      metadata: { format: 'cube', lutType: '3d', size: 2, title: 'Test Look' },
    })
  })

  it('rejects a .cube file whose data count does not match its size', async () => {
    const result = await assetRegistry.resolveByFile(
      createAssetFileInput(createCubeFile('LUT_3D_SIZE 2\n0 0 0\n', 'broken.cube')),
    )
    expect(result.status).toBe('resolved')
    if (result.status !== 'resolved') return
    await expect(
      result.value.format.validateImport!(
        createAssetFileInput(createCubeFile('LUT_3D_SIZE 2\n0 0 0\n', 'broken.cube')),
      ),
    ).rejects.toThrow('LUT 数据行数不匹配')
  })
})

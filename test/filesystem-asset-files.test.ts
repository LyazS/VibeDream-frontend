import { it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { arrayBytes, decodeNpy, encodeNpy, parseNpy } from '@/core/asset/files/npy'
import { serializeJson } from '@/core/asset/files/text'
import { parseLibraryPath, assertWritableLibraryPath } from '@/core/asset/files/libraryFileView'
import { discoverExternalImportEntries } from '@/core/media-import/ExternalEntryDiscovery'
import { buildDirectoryImportPlan } from '@/core/media-import/DirectoryImportPlanBuilder'
import { assetRegistry } from '@/core/asset/registryInstance'
import { createAssetFileInput } from '@/core/asset/registry'
import { rgba } from '@/core/asset/files/pixels'
import { supportsVideo } from '@/core/asset/files/video'

vi.mock('@/core/unifiedStore', () => ({}))
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))

it.each([
  ['uint8', new Uint8Array([0, 255])],
  ['int32', new Int32Array([2147483647, -2])],
  ['float32', new Float32Array([0.25, -8.5])],
  ['float64', new Float64Array([Math.PI, Number.MIN_VALUE])],
  ['bool', new Uint8Array([1, 0])],
] as const)('round trips %s and negative strides', (dtype, data) => {
  const value = { dtype, shape: [2], data }
  const encoded = encodeNpy({ ...value, offset: 1, strides: [-1] })
  expect(decodeNpy(encoded, value)).toEqual({ ...value, data: data.slice().reverse() })
})
it('reads independent little endian NPY, rejects inconsistent lengths, layouts and metadata', async () => {
  const sample = (type = '<i4', shape = '2,', order = 'False') => {
    const header =
      (
        "{'fortran_order': " +
        order +
        ", 'shape': (" +
        shape +
        "), 'descr': '" +
        type +
        "', }"
      ).padEnd(117) + '\n'
    return new Uint8Array([
      147,
      78,
      85,
      77,
      80,
      89,
      1,
      0,
      118,
      0,
      ...new TextEncoder().encode(header),
      255,
      255,
      255,
      255,
      42,
      0,
      0,
      0,
    ])
  }
  const bytes = sample()
  expect(Array.from(decodeNpy(bytes, { dtype: 'int32', shape: [2] }).data)).toEqual([-1, 42])
  expect(() => decodeNpy(bytes, { dtype: 'float32', shape: [2] })).toThrow()
  for (const invalid of [
    bytes.slice(0, -1),
    new Uint8Array([...bytes, 1]),
    sample('|O'),
    sample('>i4'),
    sample('<i4', '2,', 'True'),
    sample('<i4', '1,0'),
    sample('<i4', '1,2,3,4,5,6,7,8,9'),
    sample('<i4', '9007199254740991,2'),
  ]) {
    expect(() => parseNpy(invalid)).toThrow()
    await expect(
      assetRegistry.resolveAndValidateFile(createAssetFileInput(new File([invalid], 'x.npy'))),
    ).rejects.toThrow()
  }
  expect(() => arrayBytes({ dtype: 'uint8', shape: [128 * 1024 ** 2 + 1] })).toThrow()
  expect(() => encodeNpy({ shape: [2], data: new Float64Array(2), dtype: 'float64' }, 32)).toThrow()
  expect(() =>
    encodeNpy({ shape: [2], data: new Uint8Array(2), dtype: 'uint8', strides: [2] }),
  ).toThrow()
})
it('rejects lossy objects, resource types and byte buffers without evaluating accessors', () => {
  expect(serializeJson({ data: [1, 2] })).toBe('{"data":[1,2]}')
  const cycle: unknown[] = []
  cycle.push(cycle)
  const getter = vi.fn()
  for (const value of [
    cycle,
    [],
    [NaN],
    [Infinity],
    [-0],
    [1n],
    { x: undefined },
    new Array(2),
    [new Uint8Array(5)],
    new ArrayBuffer(8),
    new Date(),
    new Blob(),
    Object.defineProperty({}, 'x', { get: getter }),
  ]) {
    if (Array.isArray(value) && !value.length) expect(serializeJson(value)).toBe('[]')
    else expect(() => serializeJson(value)).toThrow()
  }
  expect(getter).not.toHaveBeenCalled()
})
it('normalizes paths and rejects traversal and normalized reserved names', () => {
  expect(parseLibraryPath('/ e\u0301 / A.md ').segments).toEqual(['é', 'A.md'])
  for (const path of ['/ . /x', '/ ../x', '/a//b', 'a.txt', '/b\\x', '/x\n', '/a/  /b', '/a//'])
    expect(() => parseLibraryPath(path)).toThrow()
  expect(() => assertWritableLibraryPath('/ __INTERNAL__ /file.txt')).toThrow()
})
it('limits input bytes before probing and rejects mismatched or empty media', async () => {
  const input = createAssetFileInput(new File(['x'.repeat(1024 ** 2 + 1)], 'large.txt'))
  const read = vi.spyOn(input, 'readBytes')
  await expect(assetRegistry.resolveAndValidateFile(input)).rejects.toMatchObject({
    code: 'content_too_large',
  })
  expect(read).not.toHaveBeenCalled()
  await expect(
    assetRegistry.resolveAndValidateFile(
      createAssetFileInput(
        new File(
          [new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0])],
          'broken.mp4',
        ),
      ),
    ),
  ).rejects.toThrow()
})
it('plans only verified media and never creates hidden or empty directory trees', async () => {
  const file = new File([readFileSync('test/browser/fixtures/red.webm')], 'video.webm')
  const plan = await buildDirectoryImportPlan({
    skipped: [],
    files: [
      ['.git', file],
      ['.config', file],
      ['.lightcut-staging', file],
      ['empty', new File(['txt'], 'a.txt')],
      ['bad', new File(['bad'], 'bad.png')],
      ['ok', file],
    ].map(([dir, value]) => ({
      sourceId: 'root',
      file: value as File,
      relativePath: [dir as string, (value as File).name],
    })),
  })
  expect(plan.directories.map((d) => d.relativePath)).toEqual([['ok']])
  expect(plan.files).toHaveLength(1)
  expect(plan.skipped).toHaveLength(5)
})
it('rejects wrong layouts and unavailable video encoders', async () => {
  expect(() =>
    rgba({ width: 2, height: 2, data: new Uint8Array(4), layout: 'rgba8' }, 1000),
  ).toThrow()
  await expect(supportsVideo('media.mp4', 64, 48)).resolves.toBe(false)
})

it('protects the managed subtree by identity while keeping ordinary projects folders', async () => {
  const file = new File(['demo'], 'original.webm')
  function folder() {
    return {
      name: 'projects',
      kind: 'directory',
      async *entries() {
        yield [file.name, { kind: 'file', getFile: async () => file }]
      },
    } as unknown as FileSystemDirectoryHandle
  }
  const managed = folder(),
    ordinary = folder()
  managed.resolve = async (handle) => (handle === managed ? [] : null)
  const result = await discoverExternalImportEntries(
    [
      { kind: 'directory', handle: managed },
      { kind: 'directory', handle: ordinary },
    ],
    undefined,
    managed,
  )
  expect(result.files.map((f) => f.relativePath)).toEqual([['projects', 'original.webm']])
  expect(result.skipped).toMatchObject([{ sourceId: 'root-0' }])
})

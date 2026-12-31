import { it, expect, vi } from 'vitest'
import { arrayBytes, decodeNpy, encodeNpy, parseNpy } from '@/core/asset/files/npy'
import { serializeJson } from '@/core/asset/files/text'
import { parseLibraryPath, assertWritableLibraryPath } from '@/core/asset/files/libraryFileView'
import { manualImportMode, manualImportAccept } from '@/core/media-import/manualImportPolicy'
import { skipScannedEntry } from '@/core/media-import/scanPolicy'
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
] as const)('round trips %s and negative strides', async (dtype, data) => {
  const value = { dtype, shape: [2], data }
  const encoded = await encodeNpy({ ...value, offset: 1, strides: [-1] })
  expect(await decodeNpy(encoded, value)).toEqual({ ...value, data: data.slice().reverse() })
})
it('stops checking boolean NPY chunks as soon as the import is cancelled', async () => {
  const data = new Uint8Array(1024 ** 2 + 1)
  const file = new File(
    [await encodeNpy({ dtype: 'bool', shape: [data.length], data })],
    'mask.npy',
  )
  const controller = new AbortController()
  const input = { ...createAssetFileInput(file, 'binary'), signal: controller.signal }
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<ArrayBuffer>()
  const slice = file.slice.bind(file)
  const slices = vi.spyOn(file, 'slice').mockImplementation((start, end) => {
    const chunk = slice(start, end)
    if (chunk.size === 1024 ** 2) {
      chunk.arrayBuffer = () => {
        entered.resolve()
        return gate.promise
      }
    }
    return chunk
  })
  try {
    const task = assetRegistry.resolveAndValidateFile(input)
    await entered.promise
    controller.abort()
    await expect(task).rejects.toBe(controller.signal.reason)
    await expect(assetRegistry.resolveAndValidateFile(input)).rejects.toBe(controller.signal.reason)
  } finally {
    gate.resolve(data.buffer)
  }
  await gate.promise
  expect(slices).toHaveBeenCalledTimes(3)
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
  expect(Array.from((await decodeNpy(bytes, { dtype: 'int32', shape: [2] })).data)).toEqual([
    -1, 42,
  ])
  await expect(decodeNpy(bytes, { dtype: 'float32', shape: [2] })).rejects.toThrow()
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
  await expect(
    encodeNpy({ shape: [2], data: new Float64Array(2), dtype: 'float64' }, 32),
  ).rejects.toThrow()
  await expect(
    encodeNpy({ shape: [2], data: new Uint8Array(2), dtype: 'uint8', strides: [2] }),
  ).rejects.toThrow()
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
it('limits manual file selection, drops and directory scans independently of the registry', () => {
  const extensions = Object.values(manualImportAccept()).flat()
  for (const ext of ['.mp4', '.mp3', '.jpg', '.svg']) {
    expect(extensions).toContain(ext)
    for (const kind of ['file', 'directory'] as const)
      expect(manualImportMode('test' + ext.toUpperCase(), kind)).toBe('link')
  }
  for (const ext of ['.ttf', '.otf', '.cube']) {
    expect(extensions).toContain(ext)
    expect(manualImportMode('test' + ext.toUpperCase(), 'file')).toBe('copy')
    expect(manualImportMode('test' + ext, 'directory')).toBeUndefined()
  }
  for (const ext of ['.json', '.txt', '.md', '.js', '.vert', '.frag', '.glsl', '.npy']) {
    expect(assetRegistry.getFormatByExtension(ext)).toBeDefined()
    expect(extensions).not.toContain(ext)
    for (const kind of ['file', 'directory'] as const)
      expect(manualImportMode('test' + ext, kind)).toBeUndefined()
  }
  for (const ext of extensions) expect(manualImportMode('test' + ext, 'file')).toBeDefined()
  for (const name of ['.svg', 'noExt', 'foo.meta', 'logo.svg.unknown'])
    expect(manualImportMode(name, 'file')).toBeUndefined()
})
it('skips hidden and protected entries during directory scans', () => {
  for (const name of ['.git', '.config', '.lightcut-staging', 'secret.mp4', '__internal__'])
    expect(skipScannedEntry(name)).toBe(true)
  expect(skipScannedEntry('projects')).toBe(false)
})
it('rejects wrong layouts and unavailable video encoders', async () => {
  expect(() =>
    rgba({ width: 2, height: 2, data: new Uint8Array(4), layout: 'rgba8' }, 1000),
  ).toThrow()
  await expect(supportsVideo(64, 48)).resolves.toBe(false)
})

it('allows cancellation between validation chunks in either NPY direction', async () => {
  const data = new Uint8Array(1024 ** 2 + 1)
  const input = { dtype: 'bool' as const, shape: [data.length], data }
  const bytes = await encodeNpy(input)
  const controller = new AbortController()
  const encoding = encodeNpy(input, Infinity, controller.signal)
  const decoding = decodeNpy(bytes, input, controller.signal)
  controller.abort()
  const stopped = await Promise.allSettled([encoding, decoding])
  expect(stopped).toEqual(
    [0, 1].map(() => ({ status: 'rejected', reason: controller.signal.reason })),
  )
  bytes[bytes.length - 1] = 2
  await expect(decodeNpy(bytes, input)).rejects.toThrow()
})

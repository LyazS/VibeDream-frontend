import { describe, expect, it, vi } from 'vitest'
import { assetRegistry } from '@/core/asset/registryInstance'
import { AssetRegistry } from '@/core/asset/registry'
import { createAssetFileInput } from '@/core/asset/registry'
import { createAssetMetaFile, resolveAssetMeta } from '@/core/asset/meta'
import type { AssetFamilyDefinition } from '@/core/asset/types'
import { createTextFamilyDefinition } from '@/core/asset/families/text'
import { validateStandaloneSfnt } from '@/core/font-assets/sfnt'

vi.mock('@/core/managers/filesystem/fileSystemService', () => ({
  fileSystemService: {},
}))

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00])
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'

function createFile(bytes: Uint8Array | string, name: string, type = ''): File {
  return new File([bytes], name, { type })
}

function createMinimalTtf(): Uint8Array {
  const tables = [
    { tag: 'head', length: 54 },
    { tag: 'hhea', length: 36 },
    { tag: 'maxp', length: 6 },
    { tag: 'cmap', length: 4 },
    { tag: 'name', length: 6 },
    { tag: 'glyf', length: 1 },
    { tag: 'loca', length: 1 },
  ]
  const headerLength = 12 + tables.length * 16
  const bytes = new Uint8Array(
    headerLength + tables.reduce((total, table) => total + table.length, 0),
  )
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x00010000)
  view.setUint16(4, tables.length)

  let offset = headerLength
  const tableOffsets = new Map<string, number>()
  tables.forEach((table, index) => {
    const recordOffset = 12 + index * 16
    for (let index = 0; index < 4; index += 1) {
      view.setUint8(recordOffset + index, table.tag.charCodeAt(index))
    }
    view.setUint32(recordOffset + 8, offset)
    view.setUint32(recordOffset + 12, table.length)
    tableOffsets.set(table.tag, offset)
    offset += table.length
  })

  const head = tableOffsets.get('head')!
  view.setUint32(head + 12, 0x5f0f3cf5)
  view.setUint16(head + 18, 1000)
  view.setUint16(tableOffsets.get('maxp')! + 4, 2)
  view.setUint16(tableOffsets.get('cmap')! + 2, 1)
  return bytes
}

describe('asset registry resolution', () => {
  it('resolves a unique extension after checking its signature', async () => {
    const result = await assetRegistry.resolveByFile(
      createAssetFileInput(createFile(PNG_BYTES, 'image.png', 'image/png')),
    )
    expect(result.status).toBe('resolved')
    if (result.status !== 'resolved') return
    expect(result.value.format.id).toBe('media.png')
    expect(result.value.family.family).toBe('media')
  })

  it('rejects renamed JPEG bytes under a PNG extension', async () => {
    const result = await assetRegistry.resolveByFile(
      createAssetFileInput(createFile(JPEG_BYTES, 'image.png', 'image/png')),
    )
    expect(result.status).toBe('unsupported')
  })

  it('rejects an invalid signature', async () => {
    const result = await assetRegistry.resolveByFile(
      createAssetFileInput(createFile('original image bytes', 'image.png', 'image/png')),
    )
    expect(result.status).toBe('unsupported')
  })

  it('accepts an SVG whose DOCTYPE or comments precede the root element', async () => {
    const document = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!-- Generator: Adobe Illustrator 27.0.0 -->',
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">',
      SVG_TEXT,
    ].join('\n')
    const result = await assetRegistry.resolveByFile(
      createAssetFileInput(createFile(document, 'drawing.svg', 'image/svg+xml')),
    )
    expect(result.status).toBe('resolved')
    if (result.status !== 'resolved') return
    expect(result.value.format.id).toBe('media.svg')
  })

  it('uses MIME only to narrow the extension candidates', async () => {
    const result = await assetRegistry.resolveByFile(
      createAssetFileInput(createFile(SVG_TEXT, 'drawing.svg', 'image/svg+xml')),
    )
    expect(result.status).toBe('resolved')
    if (result.status !== 'resolved') return
    expect(result.value.format.id).toBe('media.svg')
  })

  it('rejects an invalid SVG signature even without a MIME type', async () => {
    const result = await assetRegistry.resolveByFile(
      createAssetFileInput(createFile('not an svg document', 'notes.svg')),
    )
    expect(result.status).toBe('unsupported')
  })

  it('resolves SVG only as an image without a MIME type', async () => {
    const result = await assetRegistry.resolveByFile(
      createAssetFileInput(createFile(SVG_TEXT, 'drawing.svg')),
    )
    expect(result).toMatchObject({ status: 'resolved', value: { format: { id: 'media.svg' } } })
  })

  it('rejects an unknown extension even for PNG bytes', async () => {
    const result = await assetRegistry.resolveByFile(
      createAssetFileInput(createFile(PNG_BYTES, 'unknown.bin')),
    )
    expect(result.status).toBe('unsupported')
  })

  it('returns ambiguous when multiple formats share an extension and no signal wins', async () => {
    const registry = new AssetRegistry()
    const base = createTextFamilyDefinition()
    const formatA = {
      id: 'text.avg-a',
      family: 'text',
      capabilities: [],
      extensions: ['.avg'],
      mimeTypes: ['text/x-avg-a'],
    } as const
    const formatB = {
      id: 'text.avg-b',
      family: 'text',
      capabilities: [],
      extensions: ['.avg'],
      mimeTypes: ['text/x-avg-b'],
    } as const
    const family: AssetFamilyDefinition = {
      ...base,
      formats: [...base.formats, formatA, formatB],
    }
    registry.registerFamily(family)

    const result = await registry.resolveByFile(createAssetFileInput(createFile('avg', 'a.avg')))
    expect(result.status).toBe('ambiguous')
    if (result.status !== 'ambiguous') return
    expect(result.candidates.map((candidate) => candidate.format.id).sort()).toEqual([
      'text.avg-a',
      'text.avg-b',
    ])
  })

  it('rejects duplicate format ids and duplicate extensions in one format', () => {
    const registry = new AssetRegistry()
    const base = createTextFamilyDefinition()
    const duplicateId = {
      id: 'text.json',
      family: 'text',
      capabilities: [],
      extensions: ['.dup'],
    } as const
    expect(() =>
      registry.registerFamily({
        ...base,
        formats: [...base.formats, duplicateId],
      }),
    ).toThrow('资产格式已注册: text.json')
    expect(registry.getFamily('text')).toBeUndefined()

    const duplicateExtension = {
      id: 'text.dup',
      family: 'text',
      capabilities: [],
      extensions: ['.dup', '.DUP'],
    } as const
    expect(() =>
      registry.registerFamily({
        ...base,
        formats: [...base.formats, duplicateExtension],
      }),
    ).toThrow('资产格式包含重复扩展名: text.dup')
    expect(registry.getFamily('text')).toBeUndefined()
  })
})

describe('asset meta recovery', () => {
  const baseMeta = {
    id: 'asset-1',
    name: 'asset.bin',
    parentDirectoryId: 'root',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    content: { storageKind: 'binary', extension: '.bin', byteLength: 1 },
  } as const

  it('keeps an asset whose family is not registered', () => {
    const meta = createAssetMetaFile({ ...baseMeta, family: 'plugin', format: 'plugin.thing' })
    expect(resolveAssetMeta(meta, assetRegistry)).toEqual({
      kind: 'unsupported',
      meta,
      reason: 'family_not_registered',
    })
  })

  it('keeps an asset whose format is not registered or mismatched', () => {
    const unknown = createAssetMetaFile({ ...baseMeta, family: 'binary', format: 'binary.lut' })
    expect(resolveAssetMeta(unknown, assetRegistry)).toMatchObject({
      kind: 'unsupported',
      reason: 'format_not_registered',
    })

    const mismatched = createAssetMetaFile({
      ...baseMeta,
      family: 'text',
      format: 'media.png',
      content: { storageKind: 'binary', extension: '.png', byteLength: 1 },
    })
    expect(resolveAssetMeta(mismatched, assetRegistry)).toMatchObject({
      kind: 'invalid',
      code: 'family_format_mismatch',
    })
  })

  it('hydrates a registered format', () => {
    const meta = createAssetMetaFile({
      ...baseMeta,
      family: 'media',
      format: 'media.png',
      content: { storageKind: 'binary', extension: '.png', byteLength: 1 },
    })
    const resolved = resolveAssetMeta(meta, assetRegistry)
    expect(resolved.kind).toBe('supported')
    if (resolved.kind !== 'supported') return
    expect(resolved.resolved.family.family).toBe('media')
  })
})

describe('font validation', () => {
  it('accepts a minimal well-formed TTF container', () => {
    const result = validateStandaloneSfnt(createMinimalTtf(), 'ttf')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.flavor).toBe('ttf')
    expect(result.metadata.unitsPerEm).toBe(1000)
    expect(result.metadata.glyphCount).toBe(2)
  })

  it('rejects truncated directories and flavor mismatches', () => {
    const ttf = createMinimalTtf()
    expect(() => validateStandaloneSfnt(ttf.subarray(0, 20), 'ttf')).toThrow('字体表目录被截断')

    const otfWithTtfHeader = new Uint8Array(ttf)
    expect(() => validateStandaloneSfnt(otfWithTtfHeader, 'otf')).toThrow(
      '字体文件头与格式不一致: otf',
    )
  })

  it('validates the font through the registered format', async () => {
    const format = assetRegistry.getFormat('font.ttf')!.format
    await expect(
      format.validateImport!(
        createAssetFileInput(createFile(createMinimalTtf(), 'font.ttf', 'font/ttf')),
      ),
    ).resolves.toBeUndefined()
    await expect(
      format.validateImport!(
        createAssetFileInput(
          createFile(createMinimalTtf().subarray(0, 20), 'font.ttf', 'font/ttf'),
        ),
      ),
    ).rejects.toThrow('字体表目录被截断')
  })
})

describe('asset file input', () => {
  it('grows the cached prefix when a later caller asks for more bytes', async () => {
    const input = createAssetFileInput(createFile(new Uint8Array(10_000), 'large.bin'))
    expect((await input.readPrefix(16)).length).toBe(16)
    expect((await input.readPrefix(8192)).length).toBe(8192)
    expect((await input.readPrefix(4096)).length).toBe(4096)
  })
})

describe('asset capability matching', () => {
  it('matches preview capabilities by family, format and adapter kind', () => {
    const textAsset = { family: 'text', format: 'text.json' }
    const fontAsset = { family: 'font', format: 'font.ttf' }
    expect(assetRegistry.supports(textAsset, 'preview.text')).toBe(true)
    expect(assetRegistry.supports(textAsset, 'preview.font')).toBe(false)
    expect(assetRegistry.supports(fontAsset, 'preview.media')).toBe(false)
    expect(assetRegistry.supports({ family: 'text', format: 'media.png' }, 'preview.media')).toBe(
      false,
    )
  })

  it('rejects a mismatched family when reading a capability', async () => {
    await expect(
      assetRegistry.readForCapability({ family: 'text', format: 'media.png' }, 'package.file', {
        projectId: 'project',
        workspaceKey: null,
        assertActive: () => {},
      }),
    ).rejects.toMatchObject({ code: 'family_mismatch' })
  })
})

describe('format policy', () => {
  const groups = [
    [
      'text',
      'txt md json js glsl vert frag',
      undefined,
      ['preview.text', 'edit.text', 'package.file'],
    ],
    [
      'media',
      'png jpg jpeg gif webp bmp tiff',
      'image',
      ['preview.media', 'timeline.visual', 'package.file'],
    ],
    [
      'media',
      'mp4 m4v mov webm mkv avi wmv flv 3gp',
      'video',
      ['preview.media', 'timeline.visual', 'timeline.audio'],
    ],
    ['media', 'svg', 'image', ['preview.media', 'edit.text', 'timeline.visual', 'package.file']],
    ['media', 'ogg mp3 wav aac flac m4a wma', 'audio', ['preview.media', 'timeline.audio']],
    ['font', 'ttf otf', undefined, ['preview.font', 'package.file']],
    ['binary', 'cube', undefined, ['package.file']],
    ['binary', 'npy', undefined, []],
  ] as const
  for (const [family, names, mediaType, expected] of groups)
    for (const name of names.split(' ')) {
      const format = family + '.' + name
      it(format + ' grants exactly the declared capabilities', () => {
        expect(assetRegistry.capabilitiesFor({ family, format, mediaType })).toEqual(expected)
      })
    }
  it.each(['media', 'font', 'text', 'binary'] as const)(
    'denies an unprivileged %s format before reading',
    async (family) => {
      const registry = new AssetRegistry()
      const read = vi.fn()
      const base = assetRegistry.getFamily(family)!
      const id = family + '.test'
      registry.registerFamily({
        ...base,
        adapters: { ...base.adapters, packageFile: { supports: () => true, read } },
        formats: [{ id, family, extensions: ['.test'], capabilities: [] }],
      })
      const asset = { format: id, family, mediaType: 'image' }
      expect(registry.capabilitiesFor(asset)).toEqual([])
      expect(registry.getCapabilityAdapter(registry.getFormat(id)!, 'package.file')).toBeUndefined()
      await expect(
        registry.readForCapability(asset, 'package.file', {
          projectId: 'project',
          workspaceKey: null,
          assertActive() {},
        }),
      ).rejects.toMatchObject({ code: 'capability_unsupported' })
      expect(read).not.toHaveBeenCalled()
    },
  )
  it('checks the adapter even for declared capabilities', () => {
    const asset = { family: 'media', format: 'media.png', mediaType: 'audio' }
    expect(assetRegistry.supports(asset, 'package.file')).toBe(false)
    expect(assetRegistry.supports(asset, 'timeline.audio')).toBe(false)
  })
  it('rejects reserved extensions, empty stems, truncated and invalid inputs', async () => {
    const registry = new AssetRegistry()
    expect(() =>
      registry.registerFamily({
        ...createTextFamilyDefinition(),
        formats: [{ id: 'text.bad', family: 'text', extensions: ['.MeTa'], capabilities: [] }],
      }),
    ).toThrow()
    for (const file of [
      createFile(PNG_BYTES, 'a.png'),
      createFile('x', '.txt'),
      createFile('a', 'x.meta'),
      createFile('x', 'x.abc', 'text/plain'),
      createFile(new Uint8Array([255]), 'x.md'),
      createFile('a\0b', 'x.txt'),
    ])
      await expect(
        assetRegistry.resolveAndValidateFile(createAssetFileInput(file)),
      ).rejects.toThrow()
    const svg = createFile(SVG_TEXT, 'example.svg', 'image/svg+xml')
    expect(assetRegistry.getFormatByExtension('.svg')?.id).toBe('media.svg')
    expect(assetRegistry.getFormatByExtension('.svg', 'text')).toBeUndefined()
    await expect(
      assetRegistry.resolveAndValidateFile(createAssetFileInput(svg, 'text')),
    ).rejects.toMatchObject({ code: 'unsupported_format' })
  })
})

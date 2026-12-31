import { describe, expect, it, vi } from 'vitest'

vi.mock('@/core/managers/filesystem/fileSystemService', () => ({
  fileSystemService: {},
}))
import type { MediaLibraryAssetData, UnifiedLibraryAssetData } from '@/core/asset/types'
import { createAssetMetaFile } from '@/core/asset/meta'
import type { DisplayItem, VirtualDirectory } from '@/core/directory/types'
import { createBinaryLibraryAssetData } from '@/core/binary-assets/types'
import { createBinaryFamilyDefinition } from '@/core/asset/families/binary'
import {
  assembleEffectPackage,
  readCustomEffectConfig,
  type CustomEffectDirectorySource,
} from '@/core/custom-effects/packageFromDirectory'
import { parseCustomEffectConfig } from '@/core/custom-effects/config'
import {
  CUSTOM_EFFECT_PRESETS,
  DEFAULT_CUSTOM_EFFECT_PRESET_ID,
  createCustomEffectPresetBinaryAssets,
  createCustomEffectPresetImageAssets,
  createCustomEffectPresetFiles,
  createDefaultCustomEffectFiles,
  getCustomEffectPreset,
} from '@/core/custom-effects/templates'
import { CUSTOM_EFFECT_DIRECTORY_TYPE } from '@/core/custom-effects/types'
import { createTextLibraryAssetData } from '@/core/text-assets/types'
import {
  isTextFileExtension,
  resolveCreateTextFileName,
} from '@/core/text-assets/textFileDefinitions'

function createDirectorySource() {
  const directories = new Map<string, VirtualDirectory>()
  const assets = new Map<string, UnifiedLibraryAssetData>()
  const contents = new Map<string, DisplayItem[]>()
  const textContents = new Map<string, string>()
  const images = new Map<string, Uint8Array>()
  const reads: string[] = []
  function attach(parentId: string, item: DisplayItem): void {
    const current = contents.get(parentId) ?? []
    current.push(item)
    contents.set(parentId, current)
  }

  function addDirectory(id: string, name: string, parentId: string | null, type = 'base'): void {
    directories.set(id, {
      type,
      id,
      name,
      parentId,
      createdAt: '2026-12-05T00:00:00.000Z',
      childDirIds: [],
    })
    if (parentId) {
      directories.get(parentId)?.childDirIds.push(id)
      attach(parentId, { id, type: 'directory' })
    }
  }

  function addTextAsset(id: string, name: string, parentId: string, content: string): void {
    const extension = `.${name.split('.').pop()}`
    if (!isTextFileExtension(extension)) throw new Error(`bad test extension: ${extension}`)
    const asset = createTextLibraryAssetData(id, name, extension, parentId)
    textContents.set(id, content)
    assets.set(id, asset)
    attach(parentId, { id, type: 'asset' })
  }

  function addImageAsset(
    id: string,
    name: string,
    parentId: string,
    bytes: Uint8Array,
    options: { createdAt?: string; linkedSha?: string } = {},
  ): MediaLibraryAssetData {
    const extension = `.${name.split('.').pop()!.toLowerCase()}`
    const asset = {
      id,
      family: 'media',
      format: `media${extension}`,
      name,
      parentDirectoryId: parentId,
      createdAt: options.createdAt ?? '2026-12-05T00:00:00.000Z',
      updatedAt: options.createdAt ?? '2026-12-05T00:00:00.000Z',
      content: {
        storageKind: 'binary',
        extension,
        mimeType: 'image/png',
        byteLength: bytes.byteLength,
      },
      source: options.linkedSha
        ? {
            type: 'linked-file',
            record: {
              type: 'linked-file',
              handleId: `handle-${id}`,
              size: bytes.length,
              contentSha256: options.linkedSha,
              handleKind: 'file',
            },
          }
        : { type: 'user-selected' },
      mediaStatus: 'ready',
      mediaType: 'image',
      runtime: {},
    } as unknown as MediaLibraryAssetData
    assets.set(id, asset)
    images.set(id, bytes)
    attach(parentId, { id, type: 'asset' })
    return asset
  }

  function addBinaryAsset(id: string, name: string, parentId: string, bytes: Uint8Array): void {
    const extension = `.${name.split('.').pop()!.toLowerCase()}`
    const asset = createBinaryLibraryAssetData({
      id,
      name,
      format: `binary${extension}`,
      parentDirectoryId: parentId,
      content: {
        storageKind: 'binary',
        extension,
        mimeType: 'text/plain',
        byteLength: bytes.byteLength,
      },
      createdAt: '2026-12-05T00:00:00.000Z',
      updatedAt: '2026-12-05T00:00:00.000Z',
    })
    assets.set(id, asset)
    images.set(id, bytes)
    attach(parentId, { id, type: 'asset' })
  }

  const source: CustomEffectDirectorySource = {
    getDirectory: (id) => directories.get(id),
    getDirectoryContent: (id) => contents.get(id) ?? [],
    getAsset: (id) => assets.get(id),
    readPackageFile: async (id) => {
      reads.push(id)
      const text = textContents.get(id)
      if (text !== undefined) return { kind: 'text' as const, value: text }
      const bytes = images.get(id)
      if (bytes) return { kind: 'binary' as const, value: bytes }
      throw new Error(`missing package content: ${id}`)
    },
  }

  return {
    source,
    directories,
    assets,
    contents,
    textContents,
    images,
    reads,
    addDirectory,
    addTextAsset,
    addImageAsset,
    addBinaryAsset,
  }
}

function addDefaultPresetFiles(
  fixture: ReturnType<typeof createDirectorySource>,
  presetId = DEFAULT_CUSTOM_EFFECT_PRESET_ID,
): string {
  const preset = getCustomEffectPreset(presetId)
  if (!preset) throw new Error(`missing preset ${presetId}`)
  fixture.addDirectory('dir_effect', 'Film Grain', 'root', CUSTOM_EFFECT_DIRECTORY_TYPE)
  fixture.addDirectory('dir_shaders', 'shaders', 'dir_effect')
  const files = createCustomEffectPresetFiles(preset)
  let index = 0
  for (const [path, content] of Object.entries(files)) {
    const name = path.split('/').pop()!
    const parentId = path.includes('/') ? 'dir_shaders' : 'dir_effect'
    fixture.addTextAsset(`asset_${++index}`, name, parentId, content)
  }

  const binaryAssets = createCustomEffectPresetBinaryAssets(preset)
  if (binaryAssets.length > 0) {
    fixture.addDirectory('dir_assets', 'assets', 'dir_effect')
    for (const asset of binaryAssets) {
      fixture.addBinaryAsset(
        `binary_${++index}`,
        asset.path.split('/').pop()!,
        'dir_assets',
        asset.bytes,
      )
    }
  }
  return presetId
}

function setPackageConfig(
  fixture: ReturnType<typeof createDirectorySource>,
  config: Record<string, unknown>,
): void {
  const configAsset = [...fixture.assets.values()].find((asset) => asset.name === 'config.json')
  if (!configAsset) throw new Error('config.json missing')
  fixture.textContents.set(configAsset.id, `${JSON.stringify(config, null, 2)}\n`)
}

function getPackageManifest(fixture: ReturnType<typeof createDirectorySource>): string[] {
  const configAsset = [...fixture.assets.values()].find((asset) => asset.name === 'config.json')
  if (!configAsset) throw new Error('config.json missing')
  const content = fixture.textContents.get(configAsset.id)
  if (content === undefined) throw new Error('config.json missing')
  return parseCustomEffectConfig(content).files
}

describe('custom effect package presets', () => {
  it('ships the parameter demo, transition, subject spotlight and blank presets', () => {
    expect(CUSTOM_EFFECT_PRESETS.map((preset) => preset.id)).toEqual([
      'parameter-demo',
      'crossfade-transition',
      'blank',
    ])
    expect(CUSTOM_EFFECT_PRESETS[0].id).toBe(DEFAULT_CUSTOM_EFFECT_PRESET_ID)
  })

  it.each(CUSTOM_EFFECT_PRESETS.map((preset) => preset.id))(
    'builds a valid package for preset %s',
    (presetId) => {
      const preset = getCustomEffectPreset(presetId)!
      const files = createCustomEffectPresetFiles(preset)
      expect(Object.keys(files).sort()).toEqual([
        'config.json',
        'main.js',
        'shaders/effect.frag',
        'shaders/fullscreen.vert',
      ])

      const config = parseCustomEffectConfig(files['config.json'])
      const imageFiles = createCustomEffectPresetImageAssets(preset).map((asset) => asset.path)
      const binaryFiles = createCustomEffectPresetBinaryAssets(preset).map((asset) => asset.path)
      expect(config.files).toEqual([
        ...Object.keys(files).filter((path) => path !== 'config.json'),
        ...imageFiles,
        ...binaryFiles,
      ])
      if (presetId === 'parameter-demo') {
        expect(config.params).toEqual({
          intensity: {
            type: 'number',
            default: 1,
            min: 0,
            max: 2,
            step: 0.05,
            precision: 2,
          },
          lutMix: {
            type: 'number',
            default: 0.6,
            min: 0,
            max: 1,
            step: 0.05,
            precision: 2,
          },
          patternMix: {
            type: 'number',
            default: 0.35,
            min: 0,
            max: 1,
            step: 0.05,
            precision: 2,
          },
          angle: {
            type: 'angle',
            default: 0,
            min: -180,
            max: 180,
            step: 1,
            precision: 0,
            unit: '°',
          },
          invert: {
            type: 'boolean',
            default: false,
          },
          palette: {
            type: 'enum',
            default: 'neon',
            options: [
              { value: 'neon', label: 'Neon' },
              { value: 'sunset', label: 'Sunset' },
              { value: 'mono', label: 'Mono' },
            ],
          },
          tint: {
            type: 'text',
            default: '#22d3ee',
            description: 'Hex color, for example #22d3ee',
          },
        })
      } else if (presetId === 'crossfade-transition') {
        expect(config.params).toMatchObject({
          from: { type: 'texture', default: '', label: '起始画面' },
          to: { type: 'texture', default: '', label: '结束画面' },
          mode: {
            type: 'enum',
            default: 'crossfade',
            options: [
              { value: 'crossfade', label: '交叉淡化' },
              { value: 'slide', label: '横向推拉' },
              { value: 'wipe', label: '扫除' },
              { value: 'zoom', label: '缩放溶解' },
            ],
          },
          softness: {
            type: 'number',
            default: 0.08,
            min: 0,
            max: 0.5,
            step: 0.01,
            precision: 2,
          },
        })
      } else {
        expect(config.params).toBeUndefined()
      }
      const handles = presetId === 'parameter-demo' ? '{ draw, lut }' : '{ draw }'
      expect(files[config.entry]).toContain('export function setup()')
      expect(files[config.entry]).toContain(`return ${handles}`)
      expect(files[config.entry]).toContain(`export function render(ctx, ${handles})`)
      expect(files['shaders/effect.frag']).toContain('#version 300 es')
      expect(files['shaders/fullscreen.vert']).toContain('#version 300 es')
    },
  )

  it('keeps the default template alias on the default preset', () => {
    expect(createDefaultCustomEffectFiles()).toEqual(
      createCustomEffectPresetFiles(CUSTOM_EFFECT_PRESETS[0]),
    )
  })

  it('recognizes the effect package text extensions', () => {
    expect(isTextFileExtension('.svg')).toBe(false)
    for (const ext of ['.json', '.js', '.glsl', '.vert', '.frag']) {
      expect(isTextFileExtension(ext)).toBe(true)
    }
    expect(resolveCreateTextFileName('main.js', '.js')).toMatchObject({
      ok: true,
      name: 'main.js',
      ext: '.js',
    })
  })
})

describe('custom effect package from virtual directories', () => {
  it('stops a package read while its last binary file is materializing', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    fixture.addBinaryAsset('lut', 'grade.cube', 'dir_effect', new Uint8Array([1]))
    setPackageConfig(fixture, {
      schemaVersion: 3,
      entry: 'main.js',
      files: ['main.js', 'grade.cube'],
    })
    const controller = new AbortController()
    const started = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<ArrayBuffer>()
    const blob = new Blob(['data'])
    vi.spyOn(blob, 'arrayBuffer').mockImplementation(() => {
      started.resolve()
      return gate.promise
    })
    const family = createBinaryFamilyDefinition({
      storage: { readContent: async () => ({ kind: 'binary', value: blob }) } as never,
    })
    const read = fixture.source.readPackageFile
    fixture.source.readPackageFile = async (id, signal) => {
      if (id !== 'lut') return read(id, signal)
      expect(signal).toBe(controller.signal)
      return family.adapters.packageFile!.read(fixture.assets.get(id) as never, {
        projectId: 'p1',
        workspaceKey: 'w',
        assertActive() {},
        signal,
      })
    }
    const task = assembleEffectPackage('dir_effect', fixture.source, controller.signal)
    try {
      await Promise.race([started.promise, task])
      controller.abort()
      await expect(task).rejects.toBe(controller.signal.reason)
    } finally {
      gate.resolve(new ArrayBuffer(0))
    }
  })

  it('assembles nested directories into package-relative paths', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    fixture.addDirectory('dir_lib', 'lib', 'dir_effect')
    fixture.addTextAsset('asset_lib', 'animation.js', 'dir_lib', 'export const value = 1\n')
    setPackageConfig(fixture, {
      schemaVersion: 3,
      entry: 'main.js',
      files: ['main.js', 'lib/animation.js', 'shaders/fullscreen.vert', 'shaders/effect.frag'],
    })

    const effectPackage = await assembleEffectPackage('dir_effect', fixture.source)

    expect(effectPackage.directoryId).toBe('dir_effect')
    expect(Object.keys(effectPackage.files).sort()).toEqual([
      'config.json',
      'lib/animation.js',
      'main.js',
      'shaders/effect.frag',
      'shaders/fullscreen.vert',
    ])
    expect(effectPackage.files['shaders/effect.frag']).toContain('outColor')
  })

  it('loads only files declared in config.files', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    fixture.addDirectory('dir_lib', 'lib', 'dir_effect')
    fixture.addTextAsset('asset_lib', 'animation.js', 'dir_lib', 'export const value = 1\n')
    fixture.addImageAsset('asset_media', 'noise.png', 'dir_effect', new Uint8Array([1, 2, 3]))
    setPackageConfig(fixture, {
      schemaVersion: 3,
      entry: 'main.js',
      files: ['main.js', 'shaders/fullscreen.vert', 'shaders/effect.frag'],
    })
    fixture.reads.length = 0

    const effectPackage = await assembleEffectPackage('dir_effect', fixture.source)

    expect(Object.keys(effectPackage.files).sort()).toEqual([
      'config.json',
      'main.js',
      'shaders/effect.frag',
      'shaders/fullscreen.vert',
    ])
    expect(fixture.reads).not.toContain('asset_lib')
    expect(fixture.reads).not.toContain('asset_media')
  })

  it('reads only config.json when resolving the manifest', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    fixture.addDirectory('dir_lib', 'lib', 'dir_effect')
    fixture.addTextAsset('asset_lib', 'animation.js', 'dir_lib', 'export const value = 1\n')
    fixture.reads.length = 0

    const config = await readCustomEffectConfig('dir_effect', fixture.source)

    expect(config.files).toEqual(getPackageManifest(fixture))
    expect(fixture.reads).toHaveLength(1)
    expect(fixture.reads).not.toContain('asset_lib')
  })

  it('rejects a manifest path that does not exist', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    setPackageConfig(fixture, {
      schemaVersion: 3,
      entry: 'main.js',
      files: ['main.js', 'shaders/fullscreen.vert', 'shaders/effect.frag', 'lib/missing.js'],
    })

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /清单文件不存在: lib\/missing\.js/,
    )
  })

  it('rejects a package without config.json', async () => {
    const fixture = createDirectorySource()
    fixture.addDirectory('dir_effect', 'Broken', 'root', CUSTOM_EFFECT_DIRECTORY_TYPE)
    fixture.addTextAsset('asset_main', 'main.js', 'dir_effect', 'export function setup() {}')

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /config\.json/,
    )
  })

  it('rejects a package whose entry file is missing', async () => {
    const fixture = createDirectorySource()
    fixture.addDirectory('dir_effect', 'Broken', 'root', CUSTOM_EFFECT_DIRECTORY_TYPE)
    fixture.addTextAsset(
      'asset_config',
      'config.json',
      'dir_effect',
      '{"schemaVersion":3,"entry":"main.js","files":["main.js"]}',
    )

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /清单文件不存在: main\.js/,
    )
  })

  it('assembles declared media images as raw bytes', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    fixture.addImageAsset('asset_media', 'noise.png', 'dir_effect', bytes)
    setPackageConfig(fixture, {
      schemaVersion: 3,
      entry: 'main.js',
      files: ['main.js', 'shaders/fullscreen.vert', 'shaders/effect.frag', 'noise.png'],
    })
    fixture.reads.length = 0

    const effectPackage = await assembleEffectPackage('dir_effect', fixture.source)

    expect(effectPackage.files['noise.png']).toEqual(bytes)
    expect(fixture.reads.filter((id) => id === 'asset_media')).toHaveLength(1)
  })

  it.each([
    ['binary', '.bin'],
    ['text', '.unknown'],
  ] as const)(
    'checks unregistered %s assets with the %s extension during assembly',
    async (family, extension) => {
      const fixture = createDirectorySource()
      addDefaultPresetFiles(fixture, 'blank')
      const meta = createAssetMetaFile({
        id: 'asset_unknown',
        family,
        format: family + extension,
        name: 'extra' + extension,
        parentDirectoryId: 'dir_effect',
        createdAt: '2026-12-05T00:00:00.000Z',
        updatedAt: '2026-12-05T00:00:00.000Z',
        content: { storageKind: family, extension, byteLength: 0 },
      })
      fixture.assets.set(meta.id, {
        ...meta,
        unsupported: true,
        reason: 'format_not_registered',
        meta,
      })
      fixture.contents.get('dir_effect')?.push({ id: meta.id, type: 'asset' })
      const files = ['main.js', meta.name]
      setPackageConfig(fixture, { schemaVersion: 3, files })

      expect((await readCustomEffectConfig('dir_effect', fixture.source)).files).toEqual(files)
      await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
        `清单文件类型不支持: ${meta.name}`,
      )
      expect(fixture.reads).not.toContain(meta.id)
    },
  )

  it('rejects duplicate package paths', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    fixture.addTextAsset('asset_duplicate', 'main.js', 'dir_effect', 'export function setup() {}')

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(/重复路径/)
  })

  it('rejects a directory that is not a custom-effect root', async () => {
    const fixture = createDirectorySource()
    fixture.addDirectory('dir_plain', 'Plain', 'root')

    await expect(assembleEffectPackage('dir_plain', fixture.source)).rejects.toThrow(
      /custom-effect/,
    )
  })

  it.each([2, 4])('rejects schema version %i before reading the script', async (schemaVersion) => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture, 'blank')
    setPackageConfig(fixture, { schemaVersion, files: ['main.js'] })
    for (const read of [readCustomEffectConfig, assembleEffectPackage]) {
      await expect(read('dir_effect', fixture.source)).rejects.toThrow(
        `/Film Grain · config.json: schemaVersion 必须为 3（检测到 ${schemaVersion}）。仅支持 JavaScript v3`,
      )
    }
    expect(fixture.reads).toEqual(['asset_1', 'asset_1'])
  })

  it('requires a registered text.js asset and a readable text body', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture, 'blank')
    const asset = fixture.assets.get('asset_2')!
    expect(asset).toMatchObject({
      name: 'main.js',
      format: 'text.js',
      content: { mimeType: 'text/javascript' },
    })
    asset.format = 'text.txt'
    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /text.js.*main.js/,
    )
    asset.format = 'text.js'
    fixture.textContents.delete(asset.id)
    fixture.images.set(asset.id, new Uint8Array([1]))
    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /main.js.*文本/,
    )
  })

  it('rejects mid-read edits even when the original metadata object was mutated in place', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture, 'blank')
    const read = fixture.source.readPackageFile
    fixture.source.readPackageFile = async (id) => {
      if (id === 'asset_3') fixture.assets.get('asset_2')!.updatedAt = 'changed'
      return read(id)
    }
    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /发生变化.*main.js/,
    )
  })
})

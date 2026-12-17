import { describe, expect, it, vi } from 'vitest'

vi.mock('@/core/managers/filesystem/fileSystemService', () => ({
  fileSystemService: {},
}))
import type { MediaLibraryAssetData, UnifiedLibraryAssetData } from '@/core/asset/types'
import type { DisplayItem, VirtualDirectory } from '@/core/directory/types'
import { createBinaryLibraryAssetData } from '@/core/binary-assets/types'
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
      'subject-spotlight',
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
        'main.lua',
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
      } else if (presetId === 'subject-spotlight') {
        expect(config.params?.target).toEqual({ type: 'subjectTrack', label: '跟踪目标' })
      } else {
        expect(config.params).toBeUndefined()
      }
      expect(files[config.entry]).toContain('function setup()')
      expect(files[config.entry]).toContain('function render(ctx, state)')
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
    for (const ext of ['.json', '.lua', '.glsl', '.vert', '.frag', '.svg']) {
      expect(isTextFileExtension(ext)).toBe(true)
    }
    expect(resolveCreateTextFileName('main.lua', '.lua')).toMatchObject({
      ok: true,
      name: 'main.lua',
      ext: '.lua',
    })
  })
})

describe('custom effect package from virtual directories', () => {
  it('assembles nested directories into package-relative paths', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    fixture.addDirectory('dir_lib', 'lib', 'dir_effect')
    fixture.addTextAsset('asset_lib', 'animation.lua', 'dir_lib', 'return {}\n')
    setPackageConfig(fixture, {
      schemaVersion: 2,
      entry: 'main.lua',
      files: ['main.lua', 'lib/animation.lua', 'shaders/fullscreen.vert', 'shaders/effect.frag'],
    })

    const effectPackage = await assembleEffectPackage('dir_effect', fixture.source)

    expect(effectPackage.directoryId).toBe('dir_effect')
    expect(Object.keys(effectPackage.files).sort()).toEqual([
      'config.json',
      'lib/animation.lua',
      'main.lua',
      'shaders/effect.frag',
      'shaders/fullscreen.vert',
    ])
    expect(effectPackage.files['shaders/effect.frag']).toContain('outColor')
  })

  it('loads only files declared in config.files', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    fixture.addDirectory('dir_lib', 'lib', 'dir_effect')
    fixture.addTextAsset('asset_lib', 'animation.lua', 'dir_lib', 'return {}\n')
    fixture.addImageAsset('asset_media', 'noise.png', 'dir_effect', new Uint8Array([1, 2, 3]))
    setPackageConfig(fixture, {
      schemaVersion: 2,
      entry: 'main.lua',
      files: ['main.lua', 'shaders/fullscreen.vert', 'shaders/effect.frag'],
    })
    fixture.reads.length = 0

    const effectPackage = await assembleEffectPackage('dir_effect', fixture.source)

    expect(Object.keys(effectPackage.files).sort()).toEqual([
      'config.json',
      'main.lua',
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
    fixture.addTextAsset('asset_lib', 'animation.lua', 'dir_lib', 'return {}\n')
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
      schemaVersion: 2,
      entry: 'main.lua',
      files: ['main.lua', 'shaders/fullscreen.vert', 'shaders/effect.frag', 'lib/missing.lua'],
    })

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /清单文件不存在: lib\/missing\.lua/,
    )
  })

  it('rejects a package without config.json', async () => {
    const fixture = createDirectorySource()
    fixture.addDirectory('dir_effect', 'Broken', 'root', CUSTOM_EFFECT_DIRECTORY_TYPE)
    fixture.addTextAsset('asset_main', 'main.lua', 'dir_effect', 'function setup() end')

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
      '{"schemaVersion":2,"entry":"main.lua","files":["main.lua"]}',
    )

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /清单文件不存在: main\.lua/,
    )
  })

  it('assembles declared media images as raw bytes', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    fixture.addImageAsset('asset_media', 'noise.png', 'dir_effect', bytes)
    setPackageConfig(fixture, {
      schemaVersion: 2,
      entry: 'main.lua',
      files: ['main.lua', 'shaders/fullscreen.vert', 'shaders/effect.frag', 'noise.png'],
    })
    fixture.reads.length = 0

    const effectPackage = await assembleEffectPackage('dir_effect', fixture.source)

    expect(effectPackage.files['noise.png']).toEqual(bytes)
    expect(fixture.reads.filter((id) => id === 'asset_media')).toHaveLength(1)
  })

  it('rejects a manifest path with an unsupported asset kind', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    const binaryAsset = {
      id: 'asset_binary',
      family: 'binary',
      format: 'binary.unknown',
      name: 'noise.bin',
      parentDirectoryId: 'dir_effect',
      createdAt: '2026-12-05T00:00:00.000Z',
      updatedAt: '2026-12-05T00:00:00.000Z',
      content: {
        storageKind: 'binary',
        extension: '.bin',
        byteLength: 0,
      },
    } as unknown as UnifiedLibraryAssetData
    fixture.assets.set(binaryAsset.id, binaryAsset)
    fixture.contents.get('dir_effect')?.push({ id: binaryAsset.id, type: 'asset' })
    setPackageConfig(fixture, {
      schemaVersion: 2,
      entry: 'main.lua',
      files: ['main.lua', 'noise.bin'],
    })

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /清单文件类型不支持: noise\.bin/,
    )
  })

  it('rejects duplicate package paths', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    fixture.addTextAsset('asset_duplicate', 'main.lua', 'dir_effect', 'function setup() end')

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(/重复路径/)
  })

  it('rejects a directory that is not a custom-effect root', async () => {
    const fixture = createDirectorySource()
    fixture.addDirectory('dir_plain', 'Plain', 'root')

    await expect(assembleEffectPackage('dir_plain', fixture.source)).rejects.toThrow(
      /custom-effect/,
    )
  })
})

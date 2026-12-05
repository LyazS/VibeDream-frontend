import { describe, expect, it } from 'vitest'
import type { UnifiedLibraryAssetData } from '@/core/asset/types'
import type { DisplayItem, VirtualDirectory } from '@/core/directory/types'
import {
  assembleEffectPackage,
  computeCustomEffectPackageVersion,
  type CustomEffectDirectorySource,
} from '@/core/custom-effects/packageFromDirectory'
import { validatePackageHostIo } from '@/core/custom-effects/packageValidation'
import { parseCustomEffectConfig } from '@/core/custom-effects/config'
import {
  CUSTOM_EFFECT_PRESETS,
  DEFAULT_CUSTOM_EFFECT_PRESET_ID,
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
    asset.runtime.content = content
    asset.runtime.contentStatus = 'ready'
    assets.set(id, asset)
    attach(parentId, { id, type: 'asset' })
  }

  const source: CustomEffectDirectorySource = {
    getDirectory: (id) => directories.get(id),
    getDirectoryContent: (id) => contents.get(id) ?? [],
    getAsset: (id) => assets.get(id),
    readTextAsset: async (id) => {
      const asset = assets.get(id)
      const content = asset && 'runtime' in asset ? asset.runtime.content : null
      if (content === null || content === undefined) throw new Error(`missing text content: ${id}`)
      return content
    },
  }

  return { source, directories, assets, contents, addDirectory, addTextAsset }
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
  return presetId
}

describe('custom effect package presets', () => {
  it('ships five distinct presets with the neon pulse default', () => {
    expect(CUSTOM_EFFECT_PRESETS.map((preset) => preset.id)).toEqual([
      'neon-pulse',
      'glitch-slice',
      'vintage-vhs',
      'teal-orange',
      'parameter-demo',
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
      if (presetId === DEFAULT_CUSTOM_EFFECT_PRESET_ID) {
        expect(config.params).toEqual({
          intensity: {
            type: 'number',
            default: 1,
            min: 0,
            max: 2,
            step: 0.05,
            precision: 2,
          },
          speed: {
            type: 'number',
            default: 1,
            min: 0.1,
            max: 4,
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
        })
      } else if (presetId === 'parameter-demo') {
        expect(config.params).toEqual({
          intensity: {
            type: 'number',
            default: 1,
            min: 0,
            max: 2,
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
      } else {
        expect(config.params).toBeUndefined()
      }
      expect(files[config.entry]).toContain('function setup()')
      expect(files[config.entry]).toContain('function render(ctx, state)')
      expect(files['shaders/effect.frag']).toContain('#version 300 es')
      expect(files['shaders/fullscreen.vert']).toContain('#version 300 es')
      expect(() =>
        validatePackageHostIo({
          directoryId: 'dir_effect',
          config,
          files,
        }),
      ).not.toThrow()
    },
  )

  it('keeps the default template alias on the default preset', () => {
    expect(createDefaultCustomEffectFiles()).toEqual(
      createCustomEffectPresetFiles(CUSTOM_EFFECT_PRESETS[0]),
    )
  })

  it('recognizes the effect package text extensions', () => {
    for (const ext of ['.json', '.lua', '.glsl', '.vert', '.frag']) {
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

  it('rejects a package without config.json', async () => {
    const fixture = createDirectorySource()
    fixture.addDirectory('dir_effect', 'Broken', 'root', CUSTOM_EFFECT_DIRECTORY_TYPE)
    fixture.addTextAsset('asset_main', 'main.lua', 'dir_effect', 'function setup() end')

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /config\.json/,
    )
  })

  it('rejects a package whose entry is missing', async () => {
    const fixture = createDirectorySource()
    fixture.addDirectory('dir_effect', 'Broken', 'root', CUSTOM_EFFECT_DIRECTORY_TYPE)
    fixture.addTextAsset(
      'asset_config',
      'config.json',
      'dir_effect',
      '{"schemaVersion":1,"entry":"main.lua"}',
    )

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(/Lua 入口/)
  })

  it('rejects non-text assets in the first version', async () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    const mediaAsset = {
      id: 'asset_media',
      assetKind: 'media',
      name: 'noise.png',
      parentDirectoryId: 'dir_effect',
      createdAt: '2026-12-05T00:00:00.000Z',
    } as unknown as UnifiedLibraryAssetData
    fixture.assets.set(mediaAsset.id, mediaAsset)
    fixture.contents.get('dir_effect')?.push({ id: mediaAsset.id, type: 'asset' })

    await expect(assembleEffectPackage('dir_effect', fixture.source)).rejects.toThrow(
      /只支持文本资产/,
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

  it('changes the package version when an asset is edited', () => {
    const fixture = createDirectorySource()
    addDefaultPresetFiles(fixture)
    const before = computeCustomEffectPackageVersion('dir_effect', fixture.source)
    const mainAsset = [...fixture.assets.values()].find((asset) => asset.name === 'main.lua')
    if (!mainAsset || !('runtime' in mainAsset)) throw new Error('main.lua missing')
    mainAsset.updatedAt = '2026-12-05T00:00:01.000Z'
    const after = computeCustomEffectPackageVersion('dir_effect', fixture.source)

    expect(after).not.toBe(before)
  })
})

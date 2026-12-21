import { describe, expect, it } from 'vitest'
import {
  coerceCustomEffectParamValue,
  getCustomEffectParamDefaults,
  parseCustomEffectConfig,
  validateCustomEffectConfig,
} from '@/core/custom-effects/config'
import { createDefaultCustomEffectFiles } from '@/core/custom-effects/templates'
import {
  computeCustomEffectTiming,
  isCustomEffectItemVisibleAtFrame,
} from '@/core/custom-effects/timing'

describe('custom effect config', () => {
  it('accepts the version 3 config with a JavaScript entry and file manifest', () => {
    expect(
      validateCustomEffectConfig({
        schemaVersion: 3,
        entry: 'main.js',
        files: ['main.js', 'lib/animation.js', 'shaders/effect.frag'],
      }),
    ).toEqual({
      schemaVersion: 3,
      entry: 'main.js',
      files: ['main.js', 'lib/animation.js', 'shaders/effect.frag'],
    })
  })

  it('defaults only a missing entry and accepts a nested entry', () => {
    expect(validateCustomEffectConfig({ schemaVersion: 3, files: ['main.js'] }).entry).toBe(
      'main.js',
    )
    expect(
      parseCustomEffectConfig('{"schemaVersion":3,"entry":"src/main.js","files":["src/main.js"]}')
        .entry,
    ).toBe('src/main.js')
  })

  it.each([undefined, 1, 2, 4, '3'])('rejects schemaVersion %s', (schemaVersion) => {
    expect(() => validateCustomEffectConfig({ schemaVersion, files: ['main.js'] })).toThrow(
      /schemaVersion 必须为 3/,
    )
  })

  it.each(['main', 'main.mjs', 'main.unknown'])('requires a .js extension for %s', (entry) => {
    expect(() => validateCustomEffectConfig({ schemaVersion: 3, entry, files: [entry] })).toThrow(
      'config.json: entry 必须是 .js 文件',
    )
  })

  it.each([
    '',
    null,
    'lib\\main.js',
    'file:main.js',
    'main.js#x.js',
    'x?a.js',
    'lib//main.js',
    './main.js',
  ])('rejects invalid entry %s', (entry) => {
    expect(() => validateCustomEffectConfig({ schemaVersion: 3, entry, files: [entry] })).toThrow()
  })

  it.each(['config.json', ' main.js ', 'a/../b', 'https://site/file.js', 'x#y', 'x?y'])(
    'rejects invalid manifest member %s',
    (path) => {
      expect(() =>
        validateCustomEffectConfig({ schemaVersion: 3, files: ['main.js', path] }),
      ).toThrow()
    },
  )

  it('requires a file manifest and keeps entry inside it', () => {
    const validate = (files: unknown) =>
      validateCustomEffectConfig({ schemaVersion: 3, entry: 'main.js', files })

    expect(() => validateCustomEffectConfig({ schemaVersion: 3, entry: 'main.js' })).toThrow(
      /files/,
    )
    expect(() => validate([])).toThrow(/不能为空数组/)
    expect(() => validate(['shaders/effect.frag'])).toThrow(/entry 必须包含/)
    expect(() => validate(['main.js', 'main.js'])).toThrow(/重复路径/)
    expect(() => validate(['main.js', '../outside.js'])).toThrow(/不能包含/)
    expect(() => validate(['main.js', 1])).toThrow(/必须是字符串/)
  })

  it('rejects absolute and escaping entry paths', () => {
    expect(() =>
      validateCustomEffectConfig({ schemaVersion: 3, entry: '/main.js', files: ['/main.js'] }),
    ).toThrow()
    expect(() =>
      validateCustomEffectConfig({
        schemaVersion: 3,
        entry: '../main.js',
        files: ['../main.js'],
      }),
    ).toThrow()
  })

  it('rejects unsupported schema versions and missing files', () => {
    expect(() =>
      validateCustomEffectConfig({
        schemaVersion: 1,
        entry: 'main.js',
        files: ['main.js'],
      }),
    ).toThrow('config.json: schemaVersion 必须为 3')
    expect(() => validateCustomEffectConfig({ schemaVersion: 3 })).toThrow()
  })

  it('accepts typed parameter definitions and normalizes angle units', () => {
    const config = validateCustomEffectConfig({
      schemaVersion: 3,
      entry: 'main.js',
      files: ['main.js'],
      params: {
        intensity: {
          type: 'number',
          default: 1.25,
          min: 0,
          max: 2,
          step: 0.05,
          precision: 2,
          label: '强度',
        },
        angle: { type: 'angle', default: 45 },
        enabled: { type: 'boolean', default: true },
        mode: {
          type: 'enum',
          default: 'a',
          options: [{ value: 'a', label: 'A' }, 'b'],
        },
        label: { type: 'text', default: 'neon' },
      },
    })

    expect(config.params).toEqual({
      intensity: {
        type: 'number',
        default: 1.25,
        min: 0,
        max: 2,
        step: 0.05,
        precision: 2,
        label: '强度',
      },
      angle: { type: 'angle', default: 45, unit: '°' },
      enabled: { type: 'boolean', default: true },
      mode: {
        type: 'enum',
        default: 'a',
        options: [{ value: 'a', label: 'A' }, { value: 'b' }],
      },
      label: { type: 'text', default: 'neon' },
    })
    expect(getCustomEffectParamDefaults(config.params)).toEqual({
      intensity: 1.25,
      angle: 45,
      enabled: true,
      mode: 'a',
      label: 'neon',
    })
  })

  it('accepts texture slot parameters without a default and normalizes them to unbound', () => {
    const config = validateCustomEffectConfig({
      schemaVersion: 3,
      entry: 'main.js',
      files: ['main.js'],
      params: {
        from: { type: 'texture', label: '起始画面' },
        to: { type: 'texture', default: '' },
      },
    })

    expect(config.params).toEqual({
      from: { type: 'texture', default: '', label: '起始画面' },
      to: { type: 'texture', default: '' },
    })
    expect(getCustomEffectParamDefaults(config.params)).toEqual({ from: '', to: '' })
    expect(coerceCustomEffectParamValue(config.params!.from, '  item_a  ')).toBe('item_a')
    expect(coerceCustomEffectParamValue(config.params!.from, '   ')).toBe('')
    expect(coerceCustomEffectParamValue(config.params!.from, 3)).toBeUndefined()
  })

  it('rejects texture slots with a fixed default or numeric-only fields', () => {
    const validate = (params: unknown) =>
      validateCustomEffectConfig({
        schemaVersion: 3,
        entry: 'main.js',
        files: ['main.js'],
        params,
      })

    expect(() => validate({ from: { type: 'texture', default: 'item_a' } })).toThrow(
      /default 只能是空字符串/,
    )
    expect(() => validate({ from: { type: 'texture', min: 0 } })).toThrow(/仅适用于/)
    expect(() => validate({ from: { type: 'texture', options: [{ value: 'a' }] } })).toThrow(
      /options 仅适用于 enum/,
    )
    expect(() => validate({ MAIN_INPUT: { type: 'texture' } })).toThrow(/宿主保留/)
    expect(() => validate({ __slot: { type: 'texture' } })).toThrow(/宿主保留/)
  })

  it('clamps editable values to the declared schema range', () => {
    const definition = {
      type: 'angle' as const,
      default: 0,
      min: -180,
      max: 180,
      precision: 0,
    }
    expect(coerceCustomEffectParamValue(definition, 270)).toBe(180)
    expect(coerceCustomEffectParamValue(definition, -270)).toBe(-180)
    expect(coerceCustomEffectParamValue(definition, Number.NaN)).toBeUndefined()
  })

  it('rejects primitive parameter values instead of treating them as defaults', () => {
    expect(() =>
      validateCustomEffectConfig({
        schemaVersion: 3,
        entry: 'main.js',
        files: ['main.js'],
        params: { intensity: 1 },
      }),
    ).toThrow(/参数定义对象/)
  })

  it('rejects invalid parameter definitions', () => {
    const validate = (params: unknown) =>
      validateCustomEffectConfig({
        schemaVersion: 3,
        entry: 'main.js',
        files: ['main.js'],
        params,
      })

    expect(() => validate({ opacity: { type: 'number', default: Number.NaN } })).toThrow(/有限数字/)
    expect(() => validate({ enabled: { type: 'boolean', default: 1 } })).toThrow(/布尔值/)
    expect(() => validate({ mode: { type: 'enum', default: 'c', options: ['a', 'b'] } })).toThrow(
      /options/,
    )
    expect(() => validate({ opacity: { type: 'number', default: 1, min: 2, max: 1 } })).toThrow(
      /min 不能大于 max/,
    )
    expect(() => validate({ opacity: { type: 'number', default: 1, step: 0 } })).toThrow(/step/)
    expect(() => validate({ opacity: { type: 'number', default: 1, precision: 7 } })).toThrow(
      /precision/,
    )
    expect(() => validate({ opacity: { type: 'number', default: 1, options: ['a'] } })).toThrow(
      /options 仅适用于 enum/,
    )
  })

  it('ships a default package with a version 3 config', () => {
    const files = createDefaultCustomEffectFiles()
    const config = parseCustomEffectConfig(files['config.json'])
    expect(config.schemaVersion).toBe(3)
    expect(config.entry).toBe('main.js')
    expect(config.files).toEqual([
      'main.js',
      'shaders/fullscreen.vert',
      'shaders/effect.frag',
      'assets/test-pattern.png',
      'assets/cinematic.cube',
    ])
  })
})

describe('custom effect timing', () => {
  const range = { timelineStartTime: 90, timelineEndTime: 180 }
  it.each([90, 135, 179, 120, 90])(
    'samples frame %i independently of playback order',
    (timelineFrame) => {
      const frame = timelineFrame - 90
      expect(computeCustomEffectTiming(range, timelineFrame, 30)).toEqual({
        timelineFrame,
        frame,
        durationFrames: 90,
        fps: 30,
        time: frame / 30,
        duration: 3,
        progress: frame / 89,
      })
    },
  )

  it('rescales progress on extension and resets local time when the start moves', () => {
    const extended = { ...range, timelineEndTime: 270 }
    expect(computeCustomEffectTiming(extended, 135, 30)).toMatchObject({
      time: 1.5,
      progress: 45 / 179,
    })
    expect(
      computeCustomEffectTiming({ ...extended, timelineStartTime: 120 }, 135, 30),
    ).toMatchObject({ time: 0.5, progress: 15 / 149 })
  })

  it('keeps the end exclusive and samples the last valid frame for selected boundary preview', () => {
    expect(isCustomEffectItemVisibleAtFrame({ timeRange: range }, 180)).toBe(false)
    expect(computeCustomEffectTiming(range, 180, 30)).toEqual(
      computeCustomEffectTiming(range, 179, 30),
    )
    expect(
      computeCustomEffectTiming({ timelineStartTime: 180, timelineEndTime: 181 }, 180, 30),
    ).toEqual({
      timelineFrame: 180,
      frame: 0,
      durationFrames: 1,
      fps: 30,
      time: 0,
      duration: 1 / 30,
      progress: 1,
    })
  })

  it.each([0, -1, NaN, Infinity])('rejects invalid fps %s', (fps) => {
    expect(() => computeCustomEffectTiming(range, 90, fps)).toThrow('fps')
  })
  it('requires valid integer frames', () => {
    expect(() => computeCustomEffectTiming(range, 90.5, 30)).toThrow()
    expect(() => computeCustomEffectTiming({ ...range, timelineEndTime: 90 }, 90, 30)).toThrow()
  })
})

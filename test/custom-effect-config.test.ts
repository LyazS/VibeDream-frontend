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
  it('accepts the version 2 config with a lua entry and file manifest', () => {
    expect(
      validateCustomEffectConfig({
        schemaVersion: 2,
        entry: 'main.lua',
        files: ['main.lua', 'lib\\animation.lua', 'shaders/effect.frag'],
      }),
    ).toEqual({
      schemaVersion: 2,
      entry: 'main.lua',
      files: ['main.lua', 'lib/animation.lua', 'shaders/effect.frag'],
    })
  })

  it('normalizes windows separators in entry and file paths', () => {
    expect(
      parseCustomEffectConfig(
        '{"schemaVersion":2,"entry":"src\\\\main.lua","files":["src\\\\main.lua"]}',
      ),
    ).toEqual({
      schemaVersion: 2,
      entry: 'src/main.lua',
      files: ['src/main.lua'],
    })
  })

  it('requires a file manifest and keeps entry inside it', () => {
    const validate = (files: unknown) =>
      validateCustomEffectConfig({ schemaVersion: 2, entry: 'main.lua', files })

    expect(() => validateCustomEffectConfig({ schemaVersion: 2, entry: 'main.lua' })).toThrow(
      /files/,
    )
    expect(() => validate([])).toThrow(/不能为空数组/)
    expect(() => validate(['shaders/effect.frag'])).toThrow(/entry 必须包含/)
    expect(() => validate(['main.lua', 'main.lua'])).toThrow(/重复路径/)
    expect(() => validate(['main.lua', '../outside.lua'])).toThrow(/不能包含/)
    expect(() => validate(['main.lua', 1])).toThrow(/必须是字符串/)
  })

  it('rejects absolute and escaping entry paths', () => {
    expect(() =>
      validateCustomEffectConfig({ schemaVersion: 2, entry: '/main.lua', files: ['/main.lua'] }),
    ).toThrow()
    expect(() =>
      validateCustomEffectConfig({
        schemaVersion: 2,
        entry: '../main.lua',
        files: ['../main.lua'],
      }),
    ).toThrow()
  })

  it('rejects unsupported schema versions and missing entry', () => {
    expect(() =>
      validateCustomEffectConfig({
        schemaVersion: 1,
        entry: 'main.lua',
        files: ['main.lua'],
      }),
    ).toThrow('config.json: schemaVersion 必须为 2')
    expect(() => validateCustomEffectConfig({ schemaVersion: 2 })).toThrow()
  })

  it('accepts typed parameter definitions and normalizes angle units', () => {
    const config = validateCustomEffectConfig({
      schemaVersion: 2,
      entry: 'main.lua',
      files: ['main.lua'],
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
      schemaVersion: 2,
      entry: 'main.lua',
      files: ['main.lua'],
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
        schemaVersion: 2,
        entry: 'main.lua',
        files: ['main.lua'],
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
        schemaVersion: 2,
        entry: 'main.lua',
        files: ['main.lua'],
        params: { intensity: 1 },
      }),
    ).toThrow(/参数定义对象/)
  })

  it('rejects invalid parameter definitions', () => {
    const validate = (params: unknown) =>
      validateCustomEffectConfig({
        schemaVersion: 2,
        entry: 'main.lua',
        files: ['main.lua'],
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

  it('ships a default package with a version 2 config', () => {
    const files = createDefaultCustomEffectFiles()
    const config = parseCustomEffectConfig(files['config.json'])
    expect(config.schemaVersion).toBe(2)
    expect(config.entry).toBe('main.lua')
    expect(config.files).toEqual([
      'main.lua',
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

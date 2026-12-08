import { describe, expect, it } from 'vitest'
import {
  coerceCustomEffectParamValue,
  getCustomEffectParamDefaults,
  parseCustomEffectConfig,
  validateCustomEffectConfig,
} from '@/core/custom-effects/config'
import { createDefaultCustomEffectFiles } from '@/core/custom-effects/templates'
import { computeCustomEffectProgress } from '@/core/custom-effects/progress'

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

describe('custom effect progress', () => {
  const item = {
    timeRange: {
      timelineStartTime: 30,
      timelineEndTime: 130,
      clipStartTime: 0,
      clipEndTime: 100,
    },
  }

  it('maps the first valid frame to 0 and the last valid frame to 1', () => {
    expect(computeCustomEffectProgress(item, 30)).toBe(0)
    expect(computeCustomEffectProgress(item, 129)).toBe(1)
  })

  it('maps the middle of the item linearly', () => {
    expect(computeCustomEffectProgress(item, 30 + 99 / 2)).toBeCloseTo(0.5, 6)
  })

  it('clamps frames outside the item and handles a one-frame item', () => {
    expect(computeCustomEffectProgress(item, 0)).toBe(0)
    expect(computeCustomEffectProgress(item, 500)).toBe(1)
    expect(
      computeCustomEffectProgress(
        {
          timeRange: {
            timelineStartTime: 0,
            timelineEndTime: 1,
            clipStartTime: 0,
            clipEndTime: 1,
          },
        },
        0,
      ),
    ).toBe(1)
  })
})

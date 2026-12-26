import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ClipPropertyEditService } from '@/core/property-system/ClipPropertyEditService'
const service = new ClipPropertyEditService()

const hoisted = vi.hoisted(() => ({ store: null as Record<string, unknown> | null }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => hoisted.store }))

const DEFINITIONS = {
  strength: { type: 'number', min: 0, max: 1, precision: 2, default: 0.5 },
  mode: { type: 'enum', options: [{ value: 'add' }, { value: 'screen' }], default: 'add' },
  invert: { type: 'boolean', default: false },
  label: { type: 'text', default: '' },
  source: { type: 'texture' },
}

function range(start: number, end: number) {
  return {
    timelineStartTime: start,
    timelineEndTime: end,
    clipStartTime: 0,
    clipEndTime: end - start,
  }
}

function setupStore(effectParams: Record<string, unknown> = {}) {
  const effectItem = {
    id: 'effect_1',
    itemKind: 'custom-effect' as const,
    effectDirectoryId: 'dir_effect',
    trackId: 'track_effect',
    timeRange: { timelineStartTime: 30, timelineEndTime: 120 },
    effectParams: { ...effectParams },
    runtime: { isInitialized: false },
  }
  const videoItem = {
    id: 'clip_video',
    mediaType: 'video' as const,
    mediaItemId: 'media_video',
    trackId: 'track_video',
    timeRange: range(0, 90),
  }
  const audioItem = {
    id: 'clip_audio',
    mediaType: 'audio' as const,
    mediaItemId: 'media_audio',
    trackId: 'track_audio',
    timeRange: range(0, 90),
  }
  const setCustomEffectParams = vi.fn(async () => undefined)

  hoisted.store = {
    directories: new Map([
      [
        'dir_root',
        {
          id: 'dir_root',
          name: '素材库',
          parentId: null,
          type: 'base',
          childDirIds: ['dir_effect'],
        },
      ],
      [
        'dir_effect',
        {
          id: 'dir_effect',
          name: '光晕',
          parentId: 'dir_root',
          type: 'custom-effect',
          childDirIds: [],
        },
      ],
    ]),
    currentFrame: 0,
    getTimelineItem: (id: string) => [videoItem, audioItem].find((item) => item.id === id),
    getCustomEffectItem: (id: string) => (id === effectItem.id ? effectItem : undefined),
    getCustomEffectParamDefinitions: async () => DEFINITIONS,
    setCustomEffectParams,
  }

  return { effectItem, videoItem, audioItem, setCustomEffectParams }
}

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.store = null
})

describe('static properties on custom effect clips', () => {
  it('writes the matched effect param through the custom effect write path', async () => {
    const { effectItem, setCustomEffectParams } = setupStore({ strength: 0.25, mode: 'add' })

    const data = await service.updateClipProperties({
      clipId: effectItem.id,
      match: { 'effect.strength': 0.25 },
      apply: { 'effect.strength': 0.9 },
    })
    expect(data.itemType).toBe('custom-effect')
    expect(data.changed).toBe(true)
    expect(data.before).toEqual({ 'effect.strength': 0.25 })
    expect(data.after).toEqual({ 'effect.strength': 0.9 })
    expect(setCustomEffectParams).toHaveBeenCalledTimes(1)
    expect(setCustomEffectParams).toHaveBeenCalledWith(
      'effect_1',
      expect.objectContaining({ strength: 0.9, mode: 'add' }),
      { strength: 0.25, mode: 'add' },
    )
  })

  it('rejects a stale match, an undeclared param and media-style paths without writing', async () => {
    const { effectItem, setCustomEffectParams } = setupStore({ strength: 0.25 })

    await expect(
      service.updateClipProperties({
        clipId: effectItem.id,
        match: { 'effect.strength': 0.4 },
        apply: { 'effect.strength': 0.6 },
      }),
    ).rejects.toMatchObject({ toolCode: 'match_failed' })

    await expect(
      service.updateClipProperties({
        clipId: effectItem.id,
        match: { 'effect.glow': 0 },
        apply: { 'effect.glow': 1 },
      }),
    ).rejects.toMatchObject({ toolCode: 'effect_param_not_found' })

    await expect(
      service.updateClipProperties({
        clipId: effectItem.id,
        match: { 'visual.rotation': 0 },
        apply: { 'visual.rotation': 15 },
      }),
    ).rejects.toMatchObject({
      toolCode: 'invalid_patch_path',
      message: expect.stringContaining('effect.<参数名>'),
    })
    expect(setCustomEffectParams).not.toHaveBeenCalled()
  })

  it('rejects out-of-range numbers, wrong enum values and no-op writes', async () => {
    const { effectItem, setCustomEffectParams } = setupStore({ strength: 0.25, mode: 'add' })

    await expect(
      service.updateClipProperties({
        clipId: effectItem.id,
        match: { 'effect.strength': 0.25 },
        apply: { 'effect.strength': 1.5 },
      }),
    ).rejects.toMatchObject({ toolCode: 'invalid_value_type' })

    await expect(
      service.updateClipProperties({
        clipId: effectItem.id,
        match: { 'effect.mode': 'add' },
        apply: { 'effect.mode': 'multiply' },
      }),
    ).rejects.toMatchObject({ toolCode: 'invalid_enum_value' })

    const noop = await service.updateClipProperties({
      clipId: effectItem.id,
      match: { 'effect.strength': 0.25 },
      apply: { 'effect.strength': 0.25 },
    })
    expect(noop.changed).toBe(false)
    expect(setCustomEffectParams).not.toHaveBeenCalled()
  })

  it('validates texture slot bindings against visual clips', async () => {
    const { effectItem, setCustomEffectParams } = setupStore({ source: '' })

    const bound = await service.updateClipProperties({
      clipId: effectItem.id,
      match: { 'effect.source': '' },
      apply: { 'effect.source': 'clip_video' },
    })
    expect(bound.after).toEqual({ 'effect.source': 'clip_video' })

    await expect(
      service.updateClipProperties({
        clipId: effectItem.id,
        match: { 'effect.source': '' },
        apply: { 'effect.source': 'clip_missing' },
      }),
    ).rejects.toMatchObject({ toolCode: 'effect_slot_source_invalid' })

    await expect(
      service.updateClipProperties({
        clipId: effectItem.id,
        match: { 'effect.source': '' },
        apply: { 'effect.source': 'clip_audio' },
      }),
    ).rejects.toMatchObject({ toolCode: 'effect_slot_source_invalid' })

    await expect(
      service.updateClipProperties({
        clipId: effectItem.id,
        match: { 'effect.source': '' },
        apply: { 'effect.source': effectItem.id },
      }),
    ).rejects.toMatchObject({ toolCode: 'effect_slot_source_invalid' })
    expect(setCustomEffectParams).toHaveBeenCalledTimes(1)
  })

  it('still reports unknown ids as clip_not_found', async () => {
    setupStore()

    await expect(
      service.updateClipProperties({
        clipId: 'missing',
        match: { 'effect.strength': 0 },
        apply: { 'effect.strength': 1 },
      }),
    ).rejects.toMatchObject({ toolCode: 'clip_not_found' })
  })
})

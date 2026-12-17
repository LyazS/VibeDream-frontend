import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createToolRuntime } from '@/core/agent/runtime/ToolRuntime'
import { executeReadItem } from '@/core/agent/tools/readItem'
import { executeUpdateItem } from '@/core/agent/tools/updateItem'
import type { ToolResult } from '@/core/agent/tools/types'

vi.mock('@/core/tracking/storage', () => ({ readSubjectTrackIndex: vi.fn() }))
const hoisted = vi.hoisted(() => ({ store: null as Record<string, unknown> | null }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => hoisted.store }))

type ToolPayload = {
  itemId?: string
  itemType?: string
  code?: string
  error?: string
  changed?: boolean
  before?: Record<string, unknown>
  after?: Record<string, unknown>
  groups?: Record<string, Record<string, unknown>>
}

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

function payload(result: ToolResult): ToolPayload {
  return JSON.parse(result.output) as ToolPayload
}

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.store = null
})

describe('read_item on custom effect clips', () => {
  it('returns the timeline group and the resolved effect params with their definitions', async () => {
    const { effectItem } = setupStore({ strength: 0.25, source: 'clip_video' })

    const result = await executeReadItem({
      itemId: effectItem.id,
      propertyGroups: ['timeline', 'effect'],
    })
    const data = payload(result)

    expect(result.success).toBe(true)
    expect(data.itemId).toBe('effect_1')
    expect(data.itemType).toBe('custom-effect')
    expect(data.groups?.timeline).toMatchObject({
      trackId: 'track_effect',
      start: '00:00:01+00',
      end: '00:00:04+00',
      duration: '00:00:03+00',
    })
    expect(data.groups?.effect.effectDirectoryPath).toBe('/光晕')
    expect(data.groups?.effect.params).toMatchObject({
      strength: 0.25,
      source: 'clip_video',
      // 存储缺失的参数按 config.json 定义回落默认值。
      mode: 'add',
      invert: false,
    })
    expect(data.groups?.effect.definitions).toHaveProperty('strength')
  })

  it('rejects visual groups and sampleTime because effect clips have no animatable properties', async () => {
    const { effectItem } = setupStore()

    const visual = payload(
      await executeReadItem({ itemId: effectItem.id, propertyGroups: ['visual'] }),
    )
    expect(visual.code).toBe('group_not_supported')
    expect(visual.groups).toBeUndefined()

    const sampled = payload(
      await executeReadItem({
        itemId: effectItem.id,
        propertyGroups: ['timeline'],
        sampleTime: '00:00:02+00',
      }),
    )
    expect(sampled.code).toBe('invalid_arguments')
  })

  it('keeps media clips out of the effect group', async () => {
    setupStore()

    const result = payload(
      await executeReadItem({ itemId: 'clip_video', propertyGroups: ['effect'] }),
    )
    expect(result.code).toBe('group_not_supported')
  })
})

describe('update_item on custom effect clips', () => {
  it('writes the matched effect param through the custom effect write path', async () => {
    const { effectItem, setCustomEffectParams } = setupStore({ strength: 0.25, mode: 'add' })

    const result = await executeUpdateItem({
      itemId: effectItem.id,
      match: { 'effect.strength': 0.25 },
      apply: { 'effect.strength': 0.9 },
    })
    const data = payload(result)

    expect(result.success).toBe(true)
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

    const mismatch = payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.strength': 0.4 },
        apply: { 'effect.strength': 0.6 },
      }),
    )
    expect(mismatch.code).toBe('match_failed')

    const undeclared = payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.glow': 0 },
        apply: { 'effect.glow': 1 },
      }),
    )
    expect(undeclared.code).toBe('effect_param_not_found')

    const mediaPath = payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'visual.rotation': 0 },
        apply: { 'visual.rotation': 15 },
      }),
    )
    expect(mediaPath.code).toBe('invalid_patch_path')
    expect(mediaPath.error).toContain('effect.<参数名>')
    expect(setCustomEffectParams).not.toHaveBeenCalled()
  })

  it('rejects out-of-range numbers, wrong enum values and no-op writes', async () => {
    const { effectItem, setCustomEffectParams } = setupStore({ strength: 0.25, mode: 'add' })

    const outOfRange = payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.strength': 0.25 },
        apply: { 'effect.strength': 1.5 },
      }),
    )
    expect(outOfRange.code).toBe('invalid_value_type')

    const wrongEnum = payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.mode': 'add' },
        apply: { 'effect.mode': 'multiply' },
      }),
    )
    expect(wrongEnum.code).toBe('invalid_enum_value')

    const noop = payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.strength': 0.25 },
        apply: { 'effect.strength': 0.25 },
      }),
    )
    expect(noop.changed).toBe(false)
    expect(setCustomEffectParams).not.toHaveBeenCalled()
  })

  it('validates texture slot bindings against visual clips', async () => {
    const { effectItem, setCustomEffectParams } = setupStore({ source: '' })

    const bound = payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.source': '' },
        apply: { 'effect.source': 'clip_video' },
      }),
    )
    expect(bound.after).toEqual({ 'effect.source': 'clip_video' })

    const missing = payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.source': '' },
        apply: { 'effect.source': 'clip_missing' },
      }),
    )
    expect(missing.code).toBe('effect_slot_source_invalid')

    const audioSource = payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.source': '' },
        apply: { 'effect.source': 'clip_audio' },
      }),
    )
    expect(audioSource.code).toBe('effect_slot_source_invalid')

    const self = payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.source': '' },
        apply: { 'effect.source': effectItem.id },
      }),
    )
    expect(self.code).toBe('effect_slot_source_invalid')
    expect(setCustomEffectParams).toHaveBeenCalledTimes(1)
  })

  it('still reports unknown ids as clip_not_found', async () => {
    setupStore()

    const result = payload(
      await executeUpdateItem({
        itemId: 'missing',
        match: { 'effect.strength': 0 },
        apply: { 'effect.strength': 1 },
      }),
    )
    expect(result.code).toBe('clip_not_found')
  })
})

it('discovers saved subjects and atomically binds, matches and clears a subjectTrack', async () => {
  const { effectItem, videoItem, audioItem, setCustomEffectParams } = setupStore()
  const track = {
    id: 'runner',
    name: 'Runner',
    startUs: 33333,
    endUs: 333333,
    reviewCount: 1,
    dataHash: 'not-exposed',
  }
  Object.assign(hoisted.store!, {
    getMediaItem: () => ({ metadata: { subjectTracks: [track] } }),
    getCustomEffectParamDefinitions: async () => ({
      ...DEFINITIONS,
      target: { type: 'subjectTrack' },
    }),
  })
  const read = async (itemId: string, group: string) =>
    payload(await executeReadItem({ itemId, propertyGroups: [group] }))
  expect((await read(videoItem.id, 'timeline')).groups?.timeline.subjectTracks).toEqual([
    { id: 'runner', name: 'Runner', reviewCount: 1 },
  ])
  expect((await read(effectItem.id, 'effect')).groups?.effect.params).toHaveProperty('target', null)
  const update = async (value: unknown, match: unknown = null) =>
    payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.target': match },
        apply: { 'effect.target': value },
      }),
    )
  const binding = {
    positionSmoothing: 60,
    sizeSmoothing: 70,
    clipId: videoItem.id,
    subjectTrackId: track.id,
  }
  expect((await update({ clipId: videoItem.id, subjectTrackId: track.id })).code).toBe(
    'invalid_value_type',
  )
  expect((await update({ ...binding, extra: 0 })).code).toBe('invalid_value_type')
  expect((await update({ ...binding, clipId: audioItem.id })).code).toBe(
    'effect_track_source_invalid',
  )
  expect((await update({ ...binding, subjectTrackId: 'deleted' })).code).toBe(
    'effect_track_invalid',
  )
  expect(setCustomEffectParams).not.toHaveBeenCalled()
  expect((await update(binding)).changed).toBe(true)
  Object.assign(effectItem.effectParams, { target: binding })
  expect(
    (
      await update(null, {
        subjectTrackId: track.id,
        clipId: videoItem.id,
        positionSmoothing: 60,
        sizeSmoothing: 70,
      })
    ).changed,
  ).toBe(true)
  expect(setCustomEffectParams.mock.calls.at(-1)![1]).not.toHaveProperty('target')
})

describe('effect property schema', () => {
  const runtime = createToolRuntime()

  it('accepts the effect read group and effect param paths', () => {
    expect(() =>
      runtime.validate({
        id: 'read-effect',
        name: 'read_item',
        args: { itemId: 'effect_1', propertyGroups: ['timeline', 'effect'] },
      }),
    ).not.toThrow()

    expect(() =>
      runtime.validate({
        id: 'update-effect',
        name: 'update_item',
        args: {
          itemId: 'effect_1',
          match: { 'effect.strength': 0.5 },
          apply: { 'effect.strength': 0.8 },
        },
      }),
    ).not.toThrow()
  })

  it('rejects unknown property groups', () => {
    expect(() =>
      runtime.validate({
        id: 'read-unknown-group',
        name: 'read_item',
        args: { itemId: 'effect_1', propertyGroups: ['params'] },
      }),
    ).toThrow('TOOL_ARGUMENTS_INVALID')
  })
})

it('uses the same VFR display intervals for visible review counts and binding checks', async () => {
  const { effectItem, videoItem, setCustomEffectParams } = setupStore()
  const { encodeTrack, indexTrackData } = await import('@/core/tracking/binary')
  const { readSubjectTrackIndex } = await import('@/core/tracking/storage')
  const { blob, stats } = encodeTrack(
    {
      0: { box: [1, 2, 3, 4], score: 0.2 },
      2: { box: [2, 2, 3, 4], score: 1 },
    },
    new Float64Array([0, 40000, 100000, 140000]),
  )
  vi.mocked(readSubjectTrackIndex).mockResolvedValueOnce(
    indexTrackData(await blob.arrayBuffer(), stats),
  )
  const track = { id: 'vfr', name: 'VFR', dataHash: 'test', ...stats }
  const media = { id: videoItem.mediaItemId, runtime: {}, metadata: { subjectTracks: [track] } }
  Object.assign(hoisted.store!, {
    getMediaItem: () => media,
    getCustomEffectParamDefinitions: async () => ({ target: { type: 'subjectTrack' } }),
  })
  const read = async () =>
    payload(await executeReadItem({ itemId: videoItem.id, propertyGroups: ['timeline'] })).groups
      ?.timeline.subjectTracks
  const bind = async () =>
    payload(
      await executeUpdateItem({
        itemId: effectItem.id,
        match: { 'effect.target': null },
        apply: {
          'effect.target': {
            clipId: videoItem.id,
            subjectTrackId: track.id,
            positionSmoothing: 0,
            sizeSmoothing: 0,
          },
        },
      }),
    )
  Object.assign(videoItem.timeRange, { clipStartTime: 1, clipEndTime: 3 })
  expect(await read()).toEqual([{ id: 'vfr', name: 'VFR', reviewCount: 1 }])
  videoItem.timeRange.clipStartTime = 2
  expect(await read()).toEqual([])
  expect((await bind()).code).toBe('effect_track_invalid')
  expect(setCustomEffectParams).not.toHaveBeenCalled()
  videoItem.timeRange.clipEndTime = 4
  expect(await read()).toEqual([{ id: 'vfr', name: 'VFR', reviewCount: 0 }])
  expect((await bind()).changed).toBe(true)
})

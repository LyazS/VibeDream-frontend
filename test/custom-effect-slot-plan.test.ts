import { describe, expect, it, vi } from 'vitest'
import type { MediaType } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import {
  collectRetainedSlotSources,
  isEffectItemActiveAtFrame,
  planEffectSlots,
} from '@/core/webgl2/utils/EffectSlotPlan'

// 纯函数测试不加载时间轴查询的 UI/存储依赖链，只保留判定所需的类型守卫。
vi.mock('@/core/timelineitem/queries', () => ({
  TimelineItemQueries: {
    isVideoTimelineItem: (item: { mediaType?: string }) => item.mediaType === 'video',
    isImageTimelineItem: (item: { mediaType?: string }) => item.mediaType === 'image',
    getResolvedRenderConfig: () => ({ visual: { width: 1920, height: 1080 } }),
  },
}))
function mediaItem(
  id: string,
  mediaType: MediaType,
  options: { trackId?: string; start?: number; end?: number } = {},
): UnifiedTimelineItemData<MediaType> {
  const start = options.start ?? 0
  const end = options.end ?? 300
  return {
    id,
    mediaItemId: `media_${id}`,
    mediaType,
    trackId: options.trackId ?? 'track_media',
    timeRange: {
      timelineStartTime: start,
      timelineEndTime: end,
      clipStartTime: 0,
      clipEndTime: end - start,
    },
  } as unknown as UnifiedTimelineItemData<MediaType>
}

function effectItem(
  id: string,
  options: {
    params?: Record<string, unknown>
    start?: number
    end?: number
    trackId?: string
    status?: CustomEffectTimelineItemData['timelineStatus']
    slotKeys?: readonly string[]
  } = {},
): CustomEffectTimelineItemData {
  const start = options.start ?? 100
  const end = options.end ?? 140
  return {
    id,
    itemKind: 'custom-effect',
    effectDirectoryId: 'dir_effect',
    trackId: options.trackId ?? 'track_effect',
    timelineStatus: options.status ?? 'ready',
    timeRange: {
      timelineStartTime: start,
      timelineEndTime: end,
      clipStartTime: 0,
      clipEndTime: end - start,
    },
    effectParams: options.params,
    runtime: { isInitialized: false, slotParamKeys: options.slotKeys },
  }
}

const slotKeys = ['from', 'to']

describe('planEffectSlots', () => {
  it('takes over bound video/image clips and records bindings', () => {
    const video = mediaItem('clip_a', 'video', { start: 0, end: 150 })
    const image = mediaItem('clip_b', 'image', { start: 90, end: 210 })
    const effect = effectItem('effect_1', { params: { from: 'clip_a', to: 'clip_b' } })
    const items = new Map([
      [video.id, video],
      [image.id, image],
    ])

    const plan = planEffectSlots({
      currentFrame: 120,
      effectItems: [effect],
      isTrackVisible: () => true,
      getSlotParamKeys: () => slotKeys,
      getTimelineItem: (itemId) => items.get(itemId),
    })

    expect(plan.entries).toHaveLength(1)
    expect(plan.entries[0].bindings).toEqual([
      { paramKey: 'from', sourceItemId: 'clip_a' },
      { paramKey: 'to', sourceItemId: 'clip_b' },
    ])
    expect([...plan.takeoverItemIds].sort()).toEqual(['clip_a', 'clip_b'])
  })

  it('skips inactive effects so the source clips keep rendering', () => {
    const video = mediaItem('clip_a', 'video')
    const items = new Map([[video.id, video]])
    const options = {
      currentFrame: 120,
      isTrackVisible: () => true,
      getSlotParamKeys: () => slotKeys,
      getTimelineItem: (itemId: string) => items.get(itemId),
    }

    const outOfRange = planEffectSlots({
      ...options,
      effectItems: [effectItem('effect_1', { params: { from: 'clip_a' }, start: 200, end: 240 })],
    })
    expect(outOfRange.entries).toHaveLength(0)
    expect(outOfRange.takeoverItemIds.size).toBe(0)

    const hiddenTrack = planEffectSlots({
      ...options,
      effectItems: [effectItem('effect_1', { params: { from: 'clip_a' } })],
      isTrackVisible: (trackId) => trackId !== 'track_effect',
    })
    expect(hiddenTrack.entries).toHaveLength(0)

    const errored = planEffectSlots({
      ...options,
      effectItems: [effectItem('effect_1', { params: { from: 'clip_a' }, status: 'error' })],
    })
    expect(errored.entries).toHaveLength(0)
  })

  it('only takes over video and image clips', () => {
    const audio = mediaItem('clip_audio', 'audio')
    const text = mediaItem('clip_text', 'text')
    const effect = effectItem('effect_source')
    const items = new Map([
      [audio.id, audio],
      [text.id, text],
      [effect.id, effect as unknown as UnifiedTimelineItemData<MediaType>],
    ])

    const plan = planEffectSlots({
      currentFrame: 120,
      effectItems: [
        effectItem('effect_1', {
          params: { from: 'clip_audio', to: 'effect_source' },
        }),
      ],
      isTrackVisible: () => true,
      getSlotParamKeys: () => slotKeys,
      getTimelineItem: (itemId) => items.get(itemId),
    })

    expect(plan.entries[0].bindings).toEqual([
      { paramKey: 'from', sourceItemId: null },
      { paramKey: 'to', sourceItemId: null },
    ])
    expect(plan.takeoverItemIds.size).toBe(0)
  })

  it('dedupes repeated references and reports stale ids as unbound', () => {
    const video = mediaItem('clip_a', 'video')
    const items = new Map([[video.id, video]])
    const plan = planEffectSlots({
      currentFrame: 120,
      effectItems: [
        effectItem('effect_1', { params: { from: 'clip_a', to: 'clip_a' } }),
        effectItem('effect_2', { params: { from: ' missing ', to: 'clip_deleted' } }),
      ],
      isTrackVisible: () => true,
      getSlotParamKeys: () => slotKeys,
      getTimelineItem: (itemId) => items.get(itemId),
    })

    expect(plan.entries).toHaveLength(2)
    expect(plan.entries[0].bindings).toEqual([
      { paramKey: 'from', sourceItemId: 'clip_a' },
      { paramKey: 'to', sourceItemId: 'clip_a' },
    ])
    expect(plan.entries[1].bindings).toEqual([
      { paramKey: 'from', sourceItemId: null },
      { paramKey: 'to', sourceItemId: null },
    ])
    expect([...plan.takeoverItemIds]).toEqual(['clip_a'])
  })

  it('does not take over clips on a hidden source track', () => {
    const video = mediaItem('clip_a', 'video', { trackId: 'track_hidden' })
    const plan = planEffectSlots({
      currentFrame: 120,
      effectItems: [effectItem('effect_1', { params: { from: 'clip_a' } })],
      isTrackVisible: (trackId) => trackId !== 'track_hidden',
      getSlotParamKeys: () => slotKeys,
      getTimelineItem: () => video,
    })

    expect(plan.entries[0].bindings).toEqual([
      { paramKey: 'from', sourceItemId: null },
      { paramKey: 'to', sourceItemId: null },
    ])
    expect(plan.takeoverItemIds.size).toBe(0)
  })

  it('takes over only the frames the source clip actually renders', () => {
    const video = mediaItem('clip_a', 'video', { start: 100, end: 150 })
    const items = new Map([[video.id, video]])
    const options = {
      effectItems: [effectItem('effect_1', { params: { from: 'clip_a' }, start: 0, end: 600 })],
      isTrackVisible: () => true,
      getSlotParamKeys: () => slotKeys,
      getTimelineItem: (itemId: string) => items.get(itemId),
    }

    expect([...planEffectSlots({ ...options, currentFrame: 120 }).takeoverItemIds]).toEqual([
      'clip_a',
    ])

    // 源片段范围外：绑定保留（assigned 语义不变），但这一帧没有画面可接管。
    const outOfRange = planEffectSlots({ ...options, currentFrame: 400 })
    expect(outOfRange.entries[0].bindings).toEqual([
      { paramKey: 'from', sourceItemId: 'clip_a' },
      { paramKey: 'to', sourceItemId: null },
    ])
    expect(outOfRange.takeoverItemIds.size).toBe(0)

    // 选中片段的结束帧是可见性筛选的例外，接管计划必须同样放行。
    const boundary = planEffectSlots({
      ...options,
      currentFrame: 150,
      selectedBoundaryItemId: 'clip_a',
    })
    expect([...boundary.takeoverItemIds]).toEqual(['clip_a'])
    expect(
      planEffectSlots({ ...options, currentFrame: 150, selectedBoundaryItemId: null })
        .takeoverItemIds.size,
    ).toBe(0)
  })
})

describe('isEffectItemActiveAtFrame', () => {
  it('follows the renderer boundary exception and ignores errored effects', () => {
    const effect = effectItem('effect_1', { start: 100, end: 140 })

    expect(
      isEffectItemActiveAtFrame(effect, 120, { isTrackVisible: true, selectedBoundary: false }),
    ).toBe(true)
    expect(
      isEffectItemActiveAtFrame(effect, 140, { isTrackVisible: true, selectedBoundary: true }),
    ).toBe(true)
    expect(
      isEffectItemActiveAtFrame(effect, 140, { isTrackVisible: true, selectedBoundary: false }),
    ).toBe(false)
    expect(
      isEffectItemActiveAtFrame(effect, 120, { isTrackVisible: false, selectedBoundary: false }),
    ).toBe(false)
    expect(
      isEffectItemActiveAtFrame({ ...effect, timelineStatus: 'error' }, 120, {
        isTrackVisible: true,
        selectedBoundary: false,
      }),
    ).toBe(false)
  })
})

describe('collectRetainedSlotSources', () => {
  const existing = new Set(['clip_a', 'clip_b'])
  const hasTimelineItem = (itemId: string): boolean => existing.has(itemId)

  it('retains only clips referenced by params declared as texture slots', () => {
    const effect = effectItem('effect_1', {
      slotKeys: ['from', 'to'],
      // label 不是槽位：即便它写着片段 id，也不该保留缓存。
      params: { from: 'clip_a', to: '', label: 'clip_b' },
    })

    expect([...collectRetainedSlotSources([effect], hasTimelineItem)]).toEqual(['clip_a'])
  })

  it('releases the cache once the slot is cleared and ignores unknown ids', () => {
    const cleared = effectItem('effect_1', {
      slotKeys: ['from'],
      params: { from: '' },
    })
    expect(collectRetainedSlotSources([cleared], hasTimelineItem).size).toBe(0)

    const stale = effectItem('effect_2', {
      slotKeys: ['from'],
      params: { from: 'clip_deleted' },
    })
    expect(collectRetainedSlotSources([stale], hasTimelineItem).size).toBe(0)
  })

  it('skips effects whose slot params are not known yet', () => {
    const uncompiled = effectItem('effect_1', { params: { from: 'clip_a' } })

    expect(uncompiled.runtime.slotParamKeys).toBeUndefined()
    expect(collectRetainedSlotSources([uncompiled], hasTimelineItem).size).toBe(0)
  })
})

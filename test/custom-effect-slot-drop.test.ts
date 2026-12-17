import { describe, expect, it, vi } from 'vitest'
import { EffectSubjectTrackTargetHandler } from '@/core/drag/targets/EffectSubjectTrackTargetHandler'
import { EffectParamSlotTargetHandler } from '@/core/drag/targets/EffectParamSlotTargetHandler'
import { DropTargetType, DragSourceType } from '@/core/types/drag'
import type {
  EffectParamSlotDropTargetInfo,
  TimelineItemDragData,
  UnifiedDragData,
} from '@/core/types/drag'
import type { UnifiedTimelineModule } from '@/core/modules/UnifiedTimelineModule'
import type { MediaType } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'

// 拖放处理只依赖时间轴类型判定；避免加载查询模块背后的 UI/存储依赖链。
vi.mock('@/core/timelineitem/queries', () => ({
  TimelineItemQueries: {
    isVideoTimelineItem: (item: { mediaType?: string }) => item.mediaType === 'video',
    isImageTimelineItem: (item: { mediaType?: string }) => item.mediaType === 'image',
  },
}))

const effectItem = {
  id: 'effect_1',
  itemKind: 'custom-effect',
  effectDirectoryId: 'dir_effect',
  trackId: 'track_effect',
  timelineStatus: 'ready',
  timeRange: { timelineStartTime: 100, timelineEndTime: 140 },
  effectParams: { from: '' },
  runtime: { isInitialized: false },
} as CustomEffectTimelineItemData

const videoItem = {
  id: 'clip_video',
  mediaItemId: 'media_video',
  mediaType: 'video',
  trackId: 'track_video',
  timeRange: { timelineStartTime: 0, timelineEndTime: 150, clipStartTime: 0, clipEndTime: 150 },
} as unknown as UnifiedTimelineItemData<MediaType>

const audioItem = {
  id: 'clip_audio',
  mediaItemId: 'media_audio',
  mediaType: 'audio',
  trackId: 'track_audio',
  timeRange: { timelineStartTime: 0, timelineEndTime: 150, clipStartTime: 0, clipEndTime: 150 },
} as unknown as UnifiedTimelineItemData<MediaType>

function createHandler() {
  const timelineModule = {
    getTimelineItem: (itemId: string) =>
      itemId === videoItem.id ? videoItem : itemId === audioItem.id ? audioItem : undefined,
    getCustomEffectItem: (itemId: string) => (itemId === effectItem.id ? effectItem : undefined),
  } as unknown as UnifiedTimelineModule

  const setParams = vi.fn().mockResolvedValue(undefined)
  const handler = new EffectParamSlotTargetHandler(timelineModule, {
    getSlotParamKeys: async () => ['from', 'to'],
    setParams,
  })
  return { handler, setParams }
}

function timelineDrag(itemId: string): TimelineItemDragData {
  return {
    sourceType: DragSourceType.TIMELINE_ITEM,
    timestamp: Date.now(),
    timelineItemId: itemId,
    itemKind: 'media',
    trackId: 'track_video',
    startTime: 0,
    selectedItems: [itemId],
    dragOffset: { x: 0, y: 0 },
  }
}

const targetInfo: EffectParamSlotDropTargetInfo = {
  targetType: DropTargetType.EFFECT_PARAM_SLOT,
  targetId: effectItem.id,
  paramKey: 'from',
}

const event = {} as DragEvent

describe('EffectParamSlotTargetHandler', () => {
  it('accepts video/image clips and writes the slot value', async () => {
    const { handler, setParams } = createHandler()
    const dragData = timelineDrag(videoItem.id)

    expect(handler.canAccept(dragData)).toBe(true)
    expect(handler.handleDragOver(event, dragData, targetInfo)).toBe(true)

    const result = await handler.handleDrop(event, dragData, targetInfo)
    expect(result.success).toBe(true)
    expect(setParams).toHaveBeenCalledWith(effectItem.id, { from: videoItem.id }, { from: '' })
  })

  it('rejects audio clips and effect clips with user-facing reasons', async () => {
    const { handler, setParams } = createHandler()

    const audioResult = await handler.handleDrop(event, timelineDrag(audioItem.id), targetInfo)
    expect(audioResult).toMatchObject({ success: false, error: '槽位只接受视频或图片片段' })
    expect(handler.handleDragOver(event, timelineDrag(audioItem.id), targetInfo)).toBe(false)

    const effectResult = await handler.handleDrop(event, timelineDrag(effectItem.id), targetInfo)
    expect(effectResult).toMatchObject({ success: false, error: '不能把效果片段拖进槽位' })
    expect(setParams).not.toHaveBeenCalled()
  })

  it('rejects unknown param keys and non-timeline drags', async () => {
    const { handler, setParams } = createHandler()

    const unknownKey = await handler.handleDrop(event, timelineDrag(videoItem.id), {
      ...targetInfo,
      paramKey: 'missing',
    })
    expect(unknownKey).toMatchObject({ success: false, error: '该参数不是纹理槽位' })

    const assetDrag = {
      sourceType: DragSourceType.MEDIA_ITEM,
      timestamp: Date.now(),
      assetIds: ['media_a'],
      assetId: 'media_a',
      name: 'a',
      family: 'media',
    } as UnifiedDragData
    expect(handler.canAccept(assetDrag)).toBe(false)
    expect((await handler.handleDrop(event, assetDrag, targetInfo)).success).toBe(false)
    expect(setParams).not.toHaveBeenCalled()
  })
})

it('preserves a subject on re-drop, clears only its track on replacement and rejects other sources', async () => {
  const effect = {
    ...effectItem,
    effectParams: {
      from: '',
      target: {
        positionSmoothing: 0,
        sizeSmoothing: 45,
        clipId: videoItem.id,
        subjectTrackId: 'runner',
      },
    },
    runtime: { isInitialized: true, subjectTrackParamKeys: ['target'] },
  }
  const setParams = vi.fn()
  const target = {
    targetType: DropTargetType.EFFECT_SUBJECT_TRACK,
    targetId: effect.id,
    paramKey: 'target',
  } as const
  const handler = new EffectSubjectTrackTargetHandler(
    {
      getTimelineItem: (id) =>
        ({
          ...videoItem,
          id,
          timelineStatus: 'ready',
          mediaType: id === 'photo' ? 'image' : 'video',
        }) as UnifiedTimelineItemData,
      getCustomEffectItem: () => effect,
    },
    { setParams, getSlotParamKeys: async () => [] },
  )
  expect(await handler.handleDrop(event, timelineDrag(videoItem.id), target)).toEqual({
    success: true,
  })
  expect(handler.handleDragOver(event, timelineDrag('photo'), target)).toBe(false)
  expect(
    (await handler.handleDrop(event, timelineDrag('new'), { ...target, paramKey: 'from' })).success,
  ).toBe(false)
  expect(setParams).not.toHaveBeenCalled()
  await handler.handleDrop(event, timelineDrag('new'), target)
  expect(setParams).toHaveBeenCalledWith(
    effect.id,
    { from: '', target: { positionSmoothing: 0, sizeSmoothing: 45, clipId: 'new' } },
    effect.effectParams,
  )
})

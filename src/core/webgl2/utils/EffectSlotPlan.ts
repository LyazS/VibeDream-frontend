import type { MediaType } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import { isCustomEffectItemVisibleAtFrame } from '@/core/custom-effects/progress'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { normalizeCustomEffectSlotValue } from '@/core/custom-effects/textureSlots'

/**
 * 效果片段的纹理槽位接管计划。
 *
 * 渲染器在每一帧开始前调用 `planEffectSlots`，一次算出：
 * - 哪些效果项这一帧活跃，各自绑定了哪些槽位；
 * - 哪些时间轴片段被接管，因此不再进入主屏渲染队列。
 *
 * 槽位纹理本身在效果 pass 执行时按当前播放头现场生成，因此这里只做纯 CPU 判定，
 * 与轨道顺序完全解耦。
 */

export interface EffectSlotBinding {
  paramKey: string
  /** 解析成功的时间轴片段 id；未绑定或绑定失效时为 null。 */
  sourceItemId: string | null
}

export interface EffectSlotPlanEntry {
  effectItem: CustomEffectTimelineItemData
  bindings: EffectSlotBinding[]
}

export interface EffectSlotPlan {
  entries: EffectSlotPlanEntry[]
  /** 本帧被效果片段接管的源片段 id，多个槽位/多个效果引用同一片段时天然去重。 */
  takeoverItemIds: Set<string>
}

export interface EffectItemActivityOptions {
  /** 所属轨道当前是否可见。 */
  isTrackVisible: boolean
  /** 命中渲染器现有的「选中边界帧」例外（播放头停在选中项结束帧）。 */
  selectedBoundary: boolean
}

/**
 * 效果项是否在本帧活跃（活跃才执行 pass、才接管源片段）。
 *
 * 判定必须与渲染队列逐字一致，否则会出现「效果执行但接管计划认为不活跃」的一帧错画面。
 * `timelineStatus === 'error'` 视为不活跃：这类项不执行 pass，也不再接管源片段；
 * 否则源片段会被从主屏剔除、却没有效果画面顶上，那一块整体变空。
 */
export function isEffectItemActiveAtFrame(
  item: Pick<CustomEffectTimelineItemData, 'timelineStatus' | 'timeRange'>,
  currentFrame: number,
  options: EffectItemActivityOptions,
): boolean {
  if (item.timelineStatus === 'error') return false
  if (!options.isTrackVisible) return false
  return options.selectedBoundary || isCustomEffectItemVisibleAtFrame(item, currentFrame)
}

/** 槽位只接受视频与图片片段，避免音频/文本/效果片段形成无语义或递归引用。 */
export function isSlotSourceItem(
  item: UnifiedTimelineItemData<MediaType> | undefined,
): item is UnifiedTimelineItemData<'video'> | UnifiedTimelineItemData<'image'> {
  if (!item) return false
  return (
    TimelineItemQueries.isVideoTimelineItem(item) || TimelineItemQueries.isImageTimelineItem(item)
  )
}

export function planEffectSlots(options: {
  currentFrame: number
  effectItems: readonly CustomEffectTimelineItemData[]
  isTrackVisible: (trackId: string) => boolean
  /** 该效果项 config.json 中声明为 `texture` 的参数名。 */
  getSlotParamKeys: (item: CustomEffectTimelineItemData) => readonly string[]
  getTimelineItem: (itemId: string) => UnifiedTimelineItemData<MediaType> | undefined
  /** 渲染器现有的「选中片段结束帧」例外，默认不影响任何效果项。 */
  isSelectedBoundary?: (item: CustomEffectTimelineItemData) => boolean
  /**
   * 本帧命中的「选中片段结束帧」源片段 id。
   *
   * 可见性筛选对它有例外（结束帧仍会渲染），接管计划必须沿用同一例外，
   * 否则会出现「接管了但槽位解析按越界回落透明黑」的边界错画面。
   */
  selectedBoundaryItemId?: string | null
}): EffectSlotPlan {
  const entries: EffectSlotPlanEntry[] = []
  const takeoverItemIds = new Set<string>()

  for (const effectItem of options.effectItems) {
    const active = isEffectItemActiveAtFrame(effectItem, options.currentFrame, {
      isTrackVisible: options.isTrackVisible(effectItem.trackId),
      selectedBoundary: options.isSelectedBoundary?.(effectItem) ?? false,
    })
    if (!active) continue

    const bindings: EffectSlotBinding[] = []
    for (const paramKey of options.getSlotParamKeys(effectItem)) {
      const sourceItemId = normalizeCustomEffectSlotValue(effectItem.effectParams?.[paramKey])
      if (!sourceItemId) {
        bindings.push({ paramKey, sourceItemId: null })
        continue
      }

      const sourceItem = options.getTimelineItem(sourceItemId)
      if (!isSlotSourceItem(sourceItem)) {
        bindings.push({ paramKey, sourceItemId: null })
        continue
      }

      // 源片段轨道隐藏时它本来也不会渲染，槽位按透明黑处理并且不接管。
      if (!options.isTrackVisible(sourceItem.trackId)) {
        bindings.push({ paramKey, sourceItemId: null })
        continue
      }

      bindings.push({ paramKey, sourceItemId })
      // 只有本帧确实会渲染的源片段才需要接管：右开区间内，或命中选中片段结束帧例外。
      const rendersThisFrame =
        options.selectedBoundaryItemId === sourceItem.id ||
        (options.currentFrame >= sourceItem.timeRange.timelineStartTime &&
          options.currentFrame < sourceItem.timeRange.timelineEndTime)
      if (rendersThisFrame) takeoverItemIds.add(sourceItem.id)
    }

    entries.push({ effectItem, bindings })
  }

  return { entries, takeoverItemIds }
}

/**
 * 仍被某个效果项「声明为 `texture` 的参数」引用的源片段 id。
 *
 * 判定只看 `item.runtime.slotParamKeys`（编译时写入）和 `effectParams`，因此是纯函数：
 * 槽位被清空或改绑后该片段不再出现在结果里，渲染器据此释放 rotate pass 与整幅 target；
 * 槽位里存了非法值时按「未绑定」处理，与接管计划的归一化保持一致。
 */
export function collectRetainedSlotSources(
  effectItems: readonly CustomEffectTimelineItemData[],
  hasTimelineItem: (itemId: string) => boolean,
): Set<string> {
  const retained = new Set<string>()
  for (const item of effectItems) {
    for (const paramKey of item.runtime.slotParamKeys ?? []) {
      const sourceItemId = normalizeCustomEffectSlotValue(item.effectParams?.[paramKey])
      if (sourceItemId && hasTimelineItem(sourceItemId)) retained.add(sourceItemId)
    }
  }
  return retained
}

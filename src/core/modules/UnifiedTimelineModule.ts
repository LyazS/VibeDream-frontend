import { cloneDeep } from 'lodash'
import {
  copyCustomEffectTimeRange,
  assertCustomEffectTimeRange,
  validateCustomEffectRanges,
} from '@/core/custom-effects/timing'
import { ref } from 'vue'
import { cleanupTimelineItemBunny } from '@/core/bunnyUtils/timelineItemSetup'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { MediaType } from '@/core/mediaitem/types'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import type {
  CustomEffectTimeRange,
  CustomEffectTimelineItemData,
  CustomEffectTimelineItemRuntime,
} from '@/core/custom-effects/types'
import { ModuleRegistry, MODULE_NAMES } from './ModuleRegistry'
import type { UnifiedSelectionModule } from './UnifiedSelectionModule'

import { TimelineItemFactory } from '@/core/timelineitem/runtime/factory'

/**
 * 统一时间轴核心管理模块
 * 基于新架构的统一类型系统重构的时间轴管理功能
 *
 * 主要变化：
 * 1. 使用 UnifiedTimelineItemData 替代原有的 LocalTimelineItem 和 AsyncProcessingTimelineItem
 * 2. 使用统一的状态管理系统（3状态：ready|loading|error）
 * 3. 保持与原有模块相同的API接口，便于迁移
 * 4. 支持更丰富的时间轴项目状态和属性管理
 */
export function createUnifiedTimelineModule(registry: ModuleRegistry) {
  // ==================== 状态定义 ====================

  const timelineItems = ref<UnifiedTimelineItemData<MediaType>[]>([])
  const customEffectItems = ref<CustomEffectTimelineItemData[]>([])
  let onCustomEffectItemRemoved: ((itemId: string) => void) | null = null

  // ==================== 时间轴管理方法 ====================

  /**
   * 添加时间轴项目
   * @param timelineItem 要添加的时间轴项目
   */
  async function addTimelineItem(timelineItem: UnifiedTimelineItemData<MediaType>) {
    timelineItems.value.push(timelineItem)
  }

  async function replaceTimelineItem(
    original: UnifiedTimelineItemData<MediaType>,
    replacements: UnifiedTimelineItemData<MediaType>[],
  ) {
    const index = timelineItems.value.indexOf(original)
    if (index < 0) throw new Error('原片段已变化')
    registry
      .get<UnifiedSelectionModule>(MODULE_NAMES.SELECTION)
      .clearSelectionsForTimelineItem(original.id)
    timelineItems.value.splice(index, 1, ...replacements)
    await cleanupTimelineItemBunny(original).catch((error) => console.warn('释放原片段失败', error))
  }

  /**
   * 移除时间轴项目
   * @param timelineItemId 要移除的时间轴项目ID
   */
  async function removeTimelineItem(timelineItemId: string) {
    const index = timelineItems.value.findIndex(
      (item: UnifiedTimelineItemData<MediaType>) => item.id === timelineItemId,
    )
    if (index > -1) {
      // 直接使用registry.get获取所需模块
      const selectionModule = registry.get<UnifiedSelectionModule>(MODULE_NAMES.SELECTION)

      const item = timelineItems.value[index]

      // 🆕 同步清理选择集合中的对应ID
      selectionModule.clearSelectionsForTimelineItem(timelineItemId)
      console.log(`🗑️ 已从选择集合中移除已删除的项目: ${timelineItemId}`)

      // 同步提交集合变化，异步释放只接触已摘下的对象。
      timelineItems.value.splice(index, 1)
      await cleanupTimelineItemBunny(item).catch((error) => console.warn('释放片段资源失败', error))
    }
  }

  /**
   * 获取时间轴项目
   * @param timelineItemId 时间轴项目ID
   * @returns 时间轴项目或undefined
   */
  function getTimelineItem(timelineItemId: string): UnifiedTimelineItemData<MediaType> | undefined {
    return timelineItems.value.find(
      (item: UnifiedTimelineItemData<MediaType>) => item.id === timelineItemId,
    )
  }

  /**
   * 获取就绪状态的时间轴项目（过滤掉加载中和错误状态的项目）
   * @param timelineItemId 时间轴项目ID
   * @returns 就绪状态的时间轴项目或undefined
   */
  function getReadyTimelineItem(
    timelineItemId: string,
  ): UnifiedTimelineItemData<MediaType> | undefined {
    const item = getTimelineItem(timelineItemId)
    return item && item.timelineStatus === 'ready' ? item : undefined
  }

  /**
   * 更新时间轴项目位置
   * @param timelineItemId 时间轴项目ID
   * @param newPositionFrames 新位置（帧数）
   * @param newTrackId 新轨道ID（可选）
   */
  function updateTimelineItemPosition(
    timelineItemId: string,
    newPositionFrames: number,
    newTrackId?: string,
  ) {
    const item = getTimelineItem(timelineItemId)
    if (item) {
      // 确保新位置不为负数
      const clampedNewPositionFrames = Math.max(0, newPositionFrames)

      // 更新时间轴位置
      const durationFrames = item.timeRange.timelineEndTime - item.timeRange.timelineStartTime // 帧数
      TimelineItemFactory.setTimeRange(item, {
        timelineStartTime: clampedNewPositionFrames, // 帧数
        timelineEndTime: clampedNewPositionFrames + durationFrames, // 帧数
      })

      // 如果指定了新轨道，更新轨道ID
      if (newTrackId !== undefined) {
        item.trackId = newTrackId
      }
    }
  }

  function setTimelineItemTimeRangeForCmd(
    timelineItemId: string,
    timeRange: Partial<UnifiedTimeRange>,
  ) {
    const item = getTimelineItem(timelineItemId)
    if (!item) return

    TimelineItemFactory.setTimeRange(item, timeRange)
  }

  // ==================== 导出接口 ====================

  // ==================== 自定义效果项 ====================

  function setCustomEffectItemRemovedHandler(handler: (itemId: string) => void): void {
    onCustomEffectItemRemoved = handler
  }

  async function addCustomEffectItem(item: CustomEffectTimelineItemData): Promise<void> {
    assertCustomEffectTimeRange(item.timeRange, item.id)
    customEffectItems.value.push(item)
  }

  async function removeCustomEffectItem(itemId: string): Promise<void> {
    const index = customEffectItems.value.findIndex((item) => item.id === itemId)
    if (index < 0) return

    const selectionModule = registry.get<UnifiedSelectionModule>(MODULE_NAMES.SELECTION)
    selectionModule.clearSelectionsForTimelineItem(itemId)
    customEffectItems.value.splice(index, 1)
    onCustomEffectItemRemoved?.(itemId)
  }

  function getCustomEffectItem(itemId: string): CustomEffectTimelineItemData | undefined {
    return customEffectItems.value.find((item) => item.id === itemId)
  }

  function getCustomEffectItemsByTrack(trackId: string): CustomEffectTimelineItemData[] {
    return customEffectItems.value.filter((item) => item.trackId === trackId)
  }

  function setCustomEffectItemParams(
    itemId: string,
    params: Record<string, unknown> | undefined,
  ): void {
    const item = getCustomEffectItem(itemId)
    if (!item) return
    item.effectParams = cloneDeep(params)
  }

  function setCustomEffectItemTimeRange(itemId: string, timeRange: CustomEffectTimeRange): void {
    const item = getCustomEffectItem(itemId)
    if (item) item.timeRange = copyCustomEffectTimeRange(timeRange, itemId)
  }

  function replaceCustomEffectItems(items: CustomEffectTimelineItemData[]): void {
    validateCustomEffectRanges(items)
    customEffectItems.value = items
  }

  function createEffectRuntime(): CustomEffectTimelineItemRuntime {
    return { isInitialized: false }
  }
  return {
    // 状态
    timelineItems,
    customEffectItems,

    // 方法
    addTimelineItem,
    replaceTimelineItem,
    removeTimelineItem,
    getTimelineItem,
    getReadyTimelineItem,
    updateTimelineItemPosition,
    setTimelineItemTimeRangeForCmd,

    // 自定义效果项
    addCustomEffectItem,
    removeCustomEffectItem,
    getCustomEffectItem,
    getCustomEffectItemsByTrack,
    setCustomEffectItemTimeRange,
    setCustomEffectItemParams,
    replaceCustomEffectItems,
    setCustomEffectItemRemovedHandler,
    createEffectRuntime,
  }
}

// 导出类型定义
export type UnifiedTimelineModule = ReturnType<typeof createUnifiedTimelineModule>

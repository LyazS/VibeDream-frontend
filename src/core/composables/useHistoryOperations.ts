import { isEqual } from 'lodash'
import type { MotionFollow } from '@/core/tracking/motionFollow'
import { UpdateMotionFollowCommand } from '@/core/modules/commands/UpdateMotionFollowCommand'
import type { MediaType } from '@/core'
import type {
  AIMarkMode,
  AIMarks,
  MusicStructureOverlay,
  TimelineAnchorSource,
  UnifiedTimelineItemData,
} from '@/core/timelineitem/model/timelineItem'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import type { UnifiedTrackType } from '@/core/track/TrackTypes'
import type {
  UnifiedHistoryModule,
  UnifiedTimelineModule,
  UnifiedMediaModule,
  AssetModule,
  UnifiedConfigModule,
  UnifiedTrackModule,
  UnifiedSelectionModule,
} from '@/core/modules'
import type { UnifiedDirectoryModule } from '@/core/modules/UnifiedDirectoryModule'
import type { DisplayItem, VirtualDirectory } from '@/core/directory/types'
import {
  AddTimelineItemCommand,
  RemoveTimelineItemCommand,
  MoveTimelineItemCommand,
  SplitTimelineItemCommand,
  ResizeTimelineItemCommand,
  AddTrackCommand,
  RemoveTrackCommand,
  RenameTrackCommand,
  ToggleTrackVisibilityCommand,
  ToggleTrackMuteCommand,
  SelectTimelineSelectionsCommand,
  TrimTimelineItemCommand,
  CreateDirectoryCommand,
  RenameDirectoryCommand,
  MoveDirectoryCommand,
  DeleteEmptyDirectoryCommand,
  RenameAssetCommand,
  MoveLibraryItemsCommand,
  UpdateAIMarksCommand,
  UpdateTimelineAnchorSourceCommand,
  UpdateMusicStructureOverlayCommand,
  UpdateTimelineMarkersCommand,
  AddCustomEffectTimelineItemCommand,
  RemoveCustomEffectTimelineItemCommand,
  MoveCustomEffectTimelineItemCommand,
  SplitCustomEffectTimelineItemCommand,
  SetCustomEffectParamsCommand,
  areCustomEffectParamsEqual,
  getCustomEffectRange,
} from '@/core/modules/commands/timelineCommands'
import { ApplyChangePlanCommand } from '@/core/modules/commands/ApplyChangePlanCommand'
import {
  DeleteTextAssetCommand,
  type TextContentOperations,
} from '@/core/modules/commands/LibraryCommands'
import {
  BatchAutoArrangeCustomEffectTrackCommand,
  BatchAutoArrangeTrackCommand,
} from '@/core/modules/commands/batchCommands'
import { MoveTrackCommand } from '@/core/modules/commands/MoveTrackCommand'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import { duplicateTimelineItem } from '@/core/timelineitem/runtime/factory'
import { ClearAllKeyframesCommand } from '@/core/modules/commands/keyframeCommands'
import { buildClipSelectionId, type TimelineSelectionId } from '@/core/types/timelineSelection'
import type { ChangePlan } from '@/core/property-system'
import type { AnimationChannelKey } from '@/core/timelineitem/model/render'
import type { TrimTimelineItemSide } from '@/core/modules/commands/timelineCommands'
import {
  cloneAIMarks,
  getTimelineMarkerSourceFramesAtTimelineFrame,
  normalizeTimelineMarkers,
  timelineFrameToSourceFrame,
} from '@/core/utils/timelineMarkerUtils'
import { historyLabels } from '@/core/modules/historyLabel'
import { isTextAsset } from '@/core/asset/types'
import {
  cloneCustomEffectTimelineItem,
  createCustomEffectSplitRight,
} from '@/core/custom-effects/timelineItem'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
interface PlaybackRateUpdate {
  playbackRate: number
}

/**
 * 历史记录操作相关方法
 * 包括时间轴项目和轨道相关的历史记录操作方法
 */
export function useHistoryOperations(
  unifiedHistoryModule: UnifiedHistoryModule,
  unifiedTimelineModule: UnifiedTimelineModule,
  unifiedMediaModule: UnifiedMediaModule,
  assetModule: AssetModule,
  unifiedConfigModule: UnifiedConfigModule,
  unifiedTrackModule: UnifiedTrackModule,
  unifiedSelectionModule: UnifiedSelectionModule,
  unifiedDirectoryModule: UnifiedDirectoryModule,
  ensureTimelineItemResolved: (timelineItemId: string) => Promise<unknown>,
) {
  // ==================== 辅助函数 ====================

  function hasPlaybackRateChanges(
    oldValue: PlaybackRateUpdate,
    newValue: PlaybackRateUpdate,
  ): boolean {
    return Math.abs(oldValue.playbackRate - newValue.playbackRate) >= 0.01
  }

  function getEditableTimelineItemOrWarn(
    timelineItemId: string,
    action: string,
  ): UnifiedTimelineItemData<MediaType> | null {
    const timelineItem = unifiedTimelineModule.getTimelineItem(timelineItemId)
    if (!timelineItem) {
      console.warn(`⚠️ 时间轴项目不存在，无法${action}: ${timelineItemId}`)
      return null
    }

    if (TimelineItemQueries.isLoading(timelineItem)) {
      console.warn(`⚠️ loading 状态的时间轴项目不允许${action}: ${timelineItemId}`)
      return null
    }

    return timelineItem
  }

  // ==================== 素材库历史记录方法 ====================

  async function createDirectoryWithHistory(
    name: string,
    parentId: string,
  ): Promise<VirtualDirectory> {
    const command = new CreateDirectoryCommand(name, parentId, unifiedDirectoryModule)
    await unifiedHistoryModule.executeCommand(command)

    const directory = command.createdDirectory
    if (!directory) {
      throw new Error('创建文件夹后未找到目录数据')
    }
    return directory
  }

  async function renameDirectoryWithHistory(directoryId: string, newName: string): Promise<void> {
    await unifiedHistoryModule.executeCommand(
      new RenameDirectoryCommand(directoryId, newName, unifiedDirectoryModule),
    )
  }

  async function deleteEmptyDirectoryWithHistory(directoryId: string): Promise<void> {
    await unifiedHistoryModule.executeCommand(
      new DeleteEmptyDirectoryCommand(directoryId, unifiedDirectoryModule),
    )
  }

  async function renameAssetWithHistory(assetId: string, newName: string): Promise<void> {
    await unifiedHistoryModule.executeCommand(new RenameAssetCommand(assetId, newName, assetModule))
  }

  /**
   * 删除文本资产并保留正文快照，撤销时按原路径重建。
   * 媒体/字体/二进制删除仍走无历史的 removeAsset。
   */
  async function deleteTextAssetWithHistory(assetId: string): Promise<void> {
    const asset = assetModule.getAsset(assetId)
    if (!asset || !isTextAsset(asset)) {
      throw Object.assign(new Error('文本资产不存在'), { toolCode: 'path_not_found' })
    }
    const operations: TextContentOperations = {
      getAsset: (id) => {
        const candidate = assetModule.getAsset(id)
        return candidate && isTextAsset(candidate) ? candidate : undefined
      },
      addAsset: (next) => assetModule.addAsset(next),
      removeAsset: (id) => assetModule.removeAsset(id),
    }
    await unifiedHistoryModule.executeCommand(
      new DeleteTextAssetCommand(assetId, operations, historyLabels.deleteTextAsset(asset.name)),
    )
  }

  async function moveLibraryItemsWithHistory(
    items: DisplayItem[],
    targetDirectoryId: string,
  ): Promise<void> {
    if (items.length === 1 && items[0].type === 'directory') {
      await unifiedHistoryModule.executeCommand(
        new MoveDirectoryCommand(items[0].id, targetDirectoryId, unifiedDirectoryModule),
      )
      return
    }

    await unifiedHistoryModule.executeCommand(
      new MoveLibraryItemsCommand(items, targetDirectoryId, unifiedDirectoryModule),
    )
  }

  // ==================== 时间轴项目历史记录方法 ====================

  /**
   * 带历史记录的添加时间轴项目方法
   * 会在拖动素材到时间轴和右键添加文本的时候使用
   * @param timelineItem 要添加的时间轴项目
   */
  async function addTimelineItemWithHistory(timelineItem: UnifiedTimelineItemData<MediaType>) {
    const command = new AddTimelineItemCommand(
      timelineItem,
      unifiedTimelineModule,
      unifiedMediaModule,
      ensureTimelineItemResolved,
    )
    await unifiedHistoryModule.executeCommand(command)
  }

  /**
   * 带历史记录的删除时间轴项目方法
   * @param timelineItemId 要删除的时间轴项目ID
   */
  async function removeTimelineItemWithHistory(timelineItemId: string) {
    const command = new RemoveTimelineItemCommand(
      timelineItemId,
      unifiedTimelineModule,
      unifiedMediaModule,
      ensureTimelineItemResolved,
    )
    await unifiedHistoryModule.executeCommand(command)
  }

  async function addCustomEffectItemWithHistory(item: CustomEffectTimelineItemData): Promise<void> {
    await unifiedHistoryModule.executeCommand(
      new AddCustomEffectTimelineItemCommand(item, unifiedTimelineModule),
    )
  }

  async function removeCustomEffectItemWithHistory(itemId: string): Promise<void> {
    const item = unifiedTimelineModule.getCustomEffectItem(itemId)
    if (!item) return

    await unifiedHistoryModule.executeCommand(
      new RemoveCustomEffectTimelineItemCommand(
        cloneCustomEffectTimelineItem(item),
        unifiedTimelineModule,
      ),
    )
  }

  async function moveCustomEffectItemWithHistory(
    itemId: string,
    newPositionFrames: number,
    newTrackId?: string,
  ): Promise<void> {
    const item = unifiedTimelineModule.getCustomEffectItem(itemId)
    if (!item) return

    const oldRange = getCustomEffectRange(item)
    const duration = oldRange.timelineEndTime - oldRange.timelineStartTime
    const newStart = Math.max(0, Math.round(newPositionFrames))
    const newRange = {
      ...oldRange,
      timelineStartTime: newStart,
      timelineEndTime: newStart + duration,
      clipStartTime: 0,
      clipEndTime: duration,
    }
    const finalTrackId = newTrackId ?? item.trackId
    if (finalTrackId !== item.trackId) {
      const targetTrack = unifiedTrackModule.getTrack(finalTrackId)
      if (!targetTrack) {
        throw new Error(`目标轨道不存在: ${finalTrackId}`)
      }
      if (targetTrack.type !== 'effect') {
        throw new Error('自定义效果只能移动到 effect 轨道')
      }
    }
    if (newStart === oldRange.timelineStartTime && finalTrackId === item.trackId) return

    await unifiedHistoryModule.executeCommand(
      new MoveCustomEffectTimelineItemCommand(
        itemId,
        oldRange,
        newRange,
        item.trackId,
        finalTrackId,
        unifiedTimelineModule,
      ),
    )
  }

  async function trimCustomEffectItemWithHistory(
    itemId: string,
    side: 'left' | 'right',
    timelineFrame: number,
  ): Promise<void> {
    const item = unifiedTimelineModule.getCustomEffectItem(itemId)
    if (!item) return

    const oldRange = getCustomEffectRange(item)
    const frame = Math.max(0, Math.round(timelineFrame))
    const newStart =
      side === 'left' ? Math.min(frame, oldRange.timelineEndTime - 1) : oldRange.timelineStartTime
    const newEnd =
      side === 'right' ? Math.max(frame, oldRange.timelineStartTime + 1) : oldRange.timelineEndTime
    const newRange = {
      ...oldRange,
      timelineStartTime: newStart,
      timelineEndTime: newEnd,
      clipStartTime: 0,
      clipEndTime: newEnd - newStart,
    }
    if (
      newRange.timelineStartTime === oldRange.timelineStartTime &&
      newRange.timelineEndTime === oldRange.timelineEndTime
    ) {
      return
    }

    await unifiedHistoryModule.executeCommand(
      new MoveCustomEffectTimelineItemCommand(
        itemId,
        oldRange,
        newRange,
        item.trackId,
        item.trackId,
        unifiedTimelineModule,
      ),
    )
  }

  async function splitCustomEffectItemWithHistory(
    itemId: string,
    splitFrame: number,
  ): Promise<boolean> {
    const item = unifiedTimelineModule.getCustomEffectItem(itemId)
    if (!item) return false

    const frame = Math.round(splitFrame)
    if (frame <= item.timeRange.timelineStartTime || frame >= item.timeRange.timelineEndTime) {
      return false
    }

    const leftBefore = cloneCustomEffectTimelineItem(item)
    const leftAfter = {
      ...item.timeRange,
      timelineEndTime: frame,
      clipStartTime: 0,
      clipEndTime: frame - item.timeRange.timelineStartTime,
    }

    // The split helper generates a fresh ID and resets the right-hand runtime.
    const rightItem = createCustomEffectSplitRight(item, frame)
    await unifiedHistoryModule.executeCommand(
      new SplitCustomEffectTimelineItemCommand(
        itemId,
        leftBefore,
        leftAfter,
        rightItem,
        unifiedTimelineModule,
      ),
    )
    unifiedSelectionModule.selectTimelineSelections([buildClipSelectionId(rightItem.id)], 'replace')
    return true
  }

  async function setCustomEffectParamsWithHistory(
    itemId: string,
    nextParams: Record<string, unknown>,
    beforeParams?: Record<string, unknown>,
  ): Promise<void> {
    const item = unifiedTimelineModule.getCustomEffectItem(itemId)
    if (!item) return

    const before = { ...(beforeParams ?? item.effectParams ?? {}) }
    const after = { ...nextParams }
    if (areCustomEffectParamsEqual(before, after)) return

    await unifiedHistoryModule.executeCommand(
      new SetCustomEffectParamsCommand(itemId, before, after, unifiedTimelineModule),
    )
  }

  /**
   * 带历史记录的移动时间轴项目方法
   * @param timelineItemId 要移动的时间轴项目ID
   * @param newPositionFrames 新的时间位置（帧数）
   * @param newTrackId 新的轨道ID（可选）
   */
  async function moveTimelineItemWithHistory(
    timelineItemId: string,
    newPositionFrames: number,
    newTrackId?: string,
  ) {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '移动')
    if (!timelineItem) {
      return
    }

    // 获取当前位置和轨道
    const oldPositionFrames = timelineItem.timeRange.timelineStartTime // 帧数
    const oldTrackId = timelineItem.trackId
    const finalNewTrackId = newTrackId !== undefined ? newTrackId : oldTrackId

    // 检查是否有实际变化
    const positionChanged = Math.abs(oldPositionFrames - newPositionFrames) >= 1 // 允许1帧及以上的变化
    const trackChanged = oldTrackId !== finalNewTrackId

    if (!positionChanged && !trackChanged) {
      console.log('⚠️ 位置和轨道都没有变化，跳过移动操作')
      return
    }

    const command = new MoveTimelineItemCommand(
      timelineItemId,
      oldPositionFrames,
      newPositionFrames,
      oldTrackId,
      finalNewTrackId,
      unifiedTimelineModule,
      unifiedMediaModule,
    )
    await unifiedHistoryModule.executeCommand(command)
  }

  async function updatePlaybackRateWithHistory(timelineItemId: string, newPlaybackRate: number) {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '更新播放速度')
    if (!timelineItem) {
      return
    }

    const oldValue: PlaybackRateUpdate = { playbackRate: 1 }
    if (
      TimelineItemQueries.isVideoTimelineItem(timelineItem) ||
      TimelineItemQueries.isAudioTimelineItem(timelineItem)
    ) {
      const timeRange = timelineItem.timeRange
      const clipDuration = timeRange.clipEndTime - timeRange.clipStartTime
      const timelineDuration = timeRange.timelineEndTime - timeRange.timelineStartTime
      if (timelineDuration > 0) {
        oldValue.playbackRate = clipDuration / timelineDuration
      }
    }

    const newValue: PlaybackRateUpdate = { playbackRate: newPlaybackRate }
    if (!hasPlaybackRateChanges(oldValue, newValue)) {
      console.log('⚠️ 播放速度没有变化，跳过更新操作')
      return
    }

    const timeRange = timelineItem.timeRange
    const clipDurationFrames = timeRange.clipEndTime - timeRange.clipStartTime
    const targetPlaybackRate = Math.max(0.1, Math.min(100, newPlaybackRate))
    const newTimelineDurationFrames = Math.max(
      1,
      Math.round(clipDurationFrames / targetPlaybackRate),
    )
    const newTimeRange: UnifiedTimeRange = {
      timelineStartTime: timeRange.timelineStartTime,
      timelineEndTime: timeRange.timelineStartTime + newTimelineDurationFrames,
      clipStartTime: timeRange.clipStartTime,
      clipEndTime: timeRange.clipEndTime,
    }

    const command = new ResizeTimelineItemCommand(
      timelineItemId,
      timeRange,
      newTimeRange,
      unifiedTimelineModule,
      unifiedMediaModule,
    )
    await unifiedHistoryModule.executeCommand(command)
  }

  /**
   * 带历史记录的分割时间轴项目方法
   * @param timelineItemId 要分割的时间轴项目ID
   * @param splitTimeFrames 分割时间点数组（帧数），按时间顺序排列
   */
  async function splitTimelineItemAtTimeWithHistory(
    timelineItemId: string,
    splitTimeFrames: number[],
  ) {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '分割')
    if (!timelineItem) {
      return
    }

    const command = new SplitTimelineItemCommand(
      timelineItemId,
      timelineItem,
      splitTimeFrames,
      unifiedTimelineModule,
      unifiedMediaModule,
      ensureTimelineItemResolved,
    )
    await unifiedHistoryModule.executeCommand(command)
  }

  async function toggleTimelineItemMarkerWithHistory(
    timelineItemId: string,
    absoluteFrame: number,
  ): Promise<boolean> {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '更新片段标记')
    if (!timelineItem) {
      return false
    }

    const { timelineStartTime, timelineEndTime } = timelineItem.timeRange
    if (absoluteFrame < timelineStartTime || absoluteFrame >= timelineEndTime) {
      return false
    }

    const beforeMarkers = normalizeTimelineMarkers(timelineItem.markers, timelineItem.timeRange)
    const sourceFramesAtTimelineFrame = getTimelineMarkerSourceFramesAtTimelineFrame(
      timelineItem,
      absoluteFrame,
    )
    const sourceFrame = timelineFrameToSourceFrame(timelineItem, absoluteFrame)
    if (sourceFramesAtTimelineFrame.length === 0 && sourceFrame === undefined) {
      return false
    }

    const afterMarkers =
      sourceFramesAtTimelineFrame.length > 0
        ? beforeMarkers.filter(
            (marker) => !sourceFramesAtTimelineFrame.includes(marker.sourceFrame),
          )
        : normalizeTimelineMarkers([...beforeMarkers, { sourceFrame }])

    await unifiedHistoryModule.executeCommand(
      new UpdateTimelineMarkersCommand(
        timelineItemId,
        beforeMarkers,
        afterMarkers,
        unifiedTimelineModule,
      ),
    )
    return true
  }

  async function clearTimelineItemMarkersWithHistory(timelineItemId: string): Promise<boolean> {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '清除片段标记')
    if (!timelineItem) {
      return false
    }

    const beforeMarkers = normalizeTimelineMarkers(timelineItem.markers, timelineItem.timeRange)
    if (beforeMarkers.length === 0) {
      return false
    }

    await unifiedHistoryModule.executeCommand(
      new UpdateTimelineMarkersCommand(
        timelineItemId,
        beforeMarkers,
        [],
        unifiedTimelineModule,
        historyLabels.clearAllMarkers(),
      ),
    )
    return true
  }

  async function updateAIMarksWithHistory(
    timelineItemId: string,
    aiMarks: AIMarks | undefined,
    historyLabel = historyLabels.generateAIMarks(),
  ): Promise<boolean> {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '更新 AI 节拍')
    if (!timelineItem) {
      return false
    }

    await unifiedHistoryModule.executeCommand(
      new UpdateAIMarksCommand(
        timelineItemId,
        timelineItem.aiMarks,
        aiMarks,
        unifiedTimelineModule,
        historyLabel,
      ),
    )
    return true
  }

  async function setAIMarksModeWithHistory(
    timelineItemId: string,
    mode: AIMarkMode,
  ): Promise<boolean> {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '修改 AI 节拍显示')
    const beforeAIMarks = cloneAIMarks(timelineItem?.aiMarks)
    if (!timelineItem || !beforeAIMarks || beforeAIMarks.mode === mode) {
      return false
    }

    return updateAIMarksWithHistory(
      timelineItemId,
      { ...beforeAIMarks, mode },
      historyLabels.updateAIMarksMode(),
    )
  }

  async function clearAIMarksWithHistory(timelineItemId: string): Promise<boolean> {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '清除 AI 节拍')
    if (!timelineItem || !timelineItem.aiMarks) {
      return false
    }

    return updateAIMarksWithHistory(timelineItemId, undefined, historyLabels.clearAIMarks())
  }

  async function setTimelineAnchorSourceWithHistory(
    timelineItemId: string,
    source: TimelineAnchorSource,
  ): Promise<boolean> {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '修改自动锚点来源')
    if (!timelineItem || timelineItem.anchorSource === source) {
      return false
    }

    await unifiedHistoryModule.executeCommand(
      new UpdateTimelineAnchorSourceCommand(
        timelineItemId,
        timelineItem.anchorSource,
        source,
        unifiedTimelineModule,
      ),
    )
    return true
  }

  async function setMotionFollowWithHistory(id: string, next: MotionFollow) {
    const item = getEditableTimelineItemOrWarn(id, '修改跟踪轨迹')
    if (!item || !TimelineItemQueries.hasVisualProperties(item) || isEqual(next, item.motionFollow)) return
    await unifiedHistoryModule.executeCommand(
      new UpdateMotionFollowCommand(id, item.motionFollow, next, unifiedTimelineModule),
    )
  }

  async function setMusicStructureOverlayVisibleWithHistory(
    timelineItemId: string,
    visible: boolean,
  ): Promise<boolean> {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '修改音乐结构显示')
    if (!timelineItem || timelineItem.musicStructureOverlay?.visible === visible) {
      return false
    }

    const beforeOverlay: MusicStructureOverlay | undefined = timelineItem.musicStructureOverlay
      ? { ...timelineItem.musicStructureOverlay }
      : undefined
    const afterOverlay: MusicStructureOverlay | undefined = visible ? { visible: true } : undefined

    await unifiedHistoryModule.executeCommand(
      new UpdateMusicStructureOverlayCommand(
        timelineItemId,
        beforeOverlay,
        afterOverlay,
        unifiedTimelineModule,
      ),
    )
    return true
  }

  /**
   * 带历史记录的复制时间轴项目方法
   * @param timelineItemId 要复制的时间轴项目ID
   * @param newPositionFrames 新项目的时间位置（帧数，可选）
   * @param newTrackId 新项目的轨道ID（可选）
   */
  async function duplicateTimelineItemWithHistory(
    timelineItemId: string,
    newPositionFrames?: number,
    newTrackId?: string,
  ) {
    const timelineItem = getEditableTimelineItemOrWarn(timelineItemId, '复制')
    if (!timelineItem) {
      return
    }

    // 计算时间偏移
    const currentPosition = timelineItem.timeRange.timelineStartTime
    const targetPosition = newPositionFrames || timelineItem.timeRange.timelineEndTime
    const timeOffset = targetPosition - currentPosition

    // 使用 TimelineItemFactory 复制项目
    const duplicatedItem = duplicateTimelineItem(
      timelineItem,
      newTrackId || timelineItem.trackId,
      timeOffset,
    )

    // 使用 AddTimelineItemCommand 添加复制后的项目
    const command = new AddTimelineItemCommand(
      duplicatedItem,
      unifiedTimelineModule,
      unifiedMediaModule,
      ensureTimelineItemResolved,
    )
    await unifiedHistoryModule.executeCommand(command)
  }

  /**
   * 带历史记录的调整时间轴项目大小方法
   * @param timelineItemId 要调整的时间轴项目ID
   * @param newTimeRange 新的时间范围
   */
  async function resizeTimelineItemWithHistory(
    timelineItemId: string,
    newTimeRange: UnifiedTimeRange,
  ): Promise<boolean> {
    try {
      console.log('🔧 [UnifiedStore] 调整时间轴项目大小:', {
        timelineItemId,
        newTimeRange,
      })

      // 获取当前项目
      const currentItem = getEditableTimelineItemOrWarn(timelineItemId, '调整时间范围')
      if (!currentItem) {
        return false
      }

      // 检查时间范围是否有变化
      const currentTimeRange = currentItem.timeRange
      if (
        currentTimeRange.timelineStartTime === newTimeRange.timelineStartTime &&
        currentTimeRange.timelineEndTime === newTimeRange.timelineEndTime
      ) {
        console.log('ℹ️ [UnifiedStore] 时间范围无变化，跳过调整')
        return true
      }

      // 创建调整大小命令
      const command = new ResizeTimelineItemCommand(
        timelineItemId,
        currentTimeRange,
        newTimeRange,
        unifiedTimelineModule,
        unifiedMediaModule,
      )

      // 执行命令
      await unifiedHistoryModule.executeCommand(command)
      console.log('✅ [UnifiedStore] 时间轴项目大小调整成功')
      return true
    } catch (error) {
      console.error('❌ [UnifiedStore] 调整时间轴项目大小时发生错误:', error)
      return false
    }
  }

  async function trimTimelineItemWithHistory(
    timelineItemId: string,
    side: TrimTimelineItemSide,
    targetBoundaryFrame: number,
  ): Promise<boolean> {
    try {
      const currentItem = getEditableTimelineItemOrWarn(timelineItemId, 'Trim 时间范围')
      if (!currentItem) {
        return false
      }

      const currentBoundary =
        side === 'start'
          ? currentItem.timeRange.timelineStartTime
          : currentItem.timeRange.timelineEndTime
      if (currentBoundary === targetBoundaryFrame) {
        return true
      }

      const command = new TrimTimelineItemCommand(
        timelineItemId,
        currentItem,
        side,
        targetBoundaryFrame,
        unifiedTimelineModule,
        unifiedMediaModule,
      )

      await unifiedHistoryModule.executeCommand(command)
      return true
    } catch (error) {
      console.error('❌ [UnifiedStore] Trim 时间轴项目时发生错误:', error)
      return false
    }
  }

  /**
   * 带历史记录的添加轨道方法
   * @param type 轨道类型
   * @param position 插入位置（可选）
   */
  async function addTrackWithHistory(type: UnifiedTrackType = 'video', position?: number) {
    const command = new AddTrackCommand(type, position, unifiedTrackModule)
    await unifiedHistoryModule.executeCommand(command)
  }

  /**
   * 带历史记录的删除轨道方法
   * @param trackId 要删除的轨道ID
   */
  async function removeTrackWithHistory(trackId: string) {
    // 获取要删除的轨道
    const track = unifiedTrackModule.getTrack(trackId)
    if (!track) {
      console.warn(`⚠️ 轨道不存在，无法删除: ${trackId}`)
      return
    }

    const command = new RemoveTrackCommand(
      trackId,
      unifiedTrackModule,
      unifiedTimelineModule,
      unifiedMediaModule,
      ensureTimelineItemResolved,
    )
    await unifiedHistoryModule.executeCommand(command)
  }

  /**
   * 带历史记录的重命名轨道方法
   * @param trackId 要重命名的轨道ID
   * @param newName 新名称
   */
  async function renameTrackWithHistory(trackId: string, newName: string) {
    // 获取要重命名的轨道
    const track = unifiedTrackModule.getTrack(trackId)
    if (!track) {
      console.warn(`⚠️ 轨道不存在，无法重命名: ${trackId}`)
      return
    }

    const command = new RenameTrackCommand(trackId, newName, unifiedTrackModule)
    await unifiedHistoryModule.executeCommand(command)
  }

  /**
   * 带历史记录的自动排列轨道方法
   * 根据轨道ID自动排列该轨道上的所有时间轴项目
   * @param trackId 要排列的轨道ID
   */
  async function autoArrangeTrackWithHistory(trackId: string) {
    const track = unifiedTrackModule.getTrack(trackId)
    if (!track) return

    if (track.type === 'effect') {
      const command = new BatchAutoArrangeCustomEffectTrackCommand(
        trackId,
        unifiedTimelineModule.customEffectItems.value.filter((item) => item.trackId === trackId),
        unifiedTimelineModule,
        unifiedTrackModule,
      )
      await unifiedHistoryModule.executeCommand(command)
      return
    }

    const command = new BatchAutoArrangeTrackCommand(
      trackId,
      unifiedTimelineModule.timelineItems.value.filter((item) => item.trackId === trackId),
      unifiedTimelineModule,
      unifiedMediaModule,
      unifiedTrackModule,
    )
    await unifiedHistoryModule.executeCommand(command)
  }

  /**
   * 带历史记录的切换轨道可见性方法
   * @param trackId 要切换的轨道ID
   */
  async function toggleTrackVisibilityWithHistory(trackId: string) {
    // 获取要切换的轨道
    const track = unifiedTrackModule.getTrack(trackId)
    if (!track) {
      console.warn(`⚠️ 轨道不存在，无法切换可见性: ${trackId}`)
      return
    }

    const command = new ToggleTrackVisibilityCommand(trackId, unifiedTrackModule)
    await unifiedHistoryModule.executeCommand(command)
  }

  /**
   * 带历史记录的切换轨道静音方法
   * @param trackId 要切换的轨道ID
   */
  async function toggleTrackMuteWithHistory(trackId: string) {
    // 获取要切换的轨道
    const track = unifiedTrackModule.getTrack(trackId)
    if (!track) {
      console.warn(`⚠️ 轨道不存在，无法切换静音: ${trackId}`)
      return
    }

    const command = new ToggleTrackMuteCommand(trackId, unifiedTrackModule)
    await unifiedHistoryModule.executeCommand(command)
  }

  /**
   * 带历史记录的移动轨道方法
   * @param trackId 要移动的轨道ID
   * @param newPosition 新位置索引
   */
  async function moveTrackWithHistory(trackId: string, newPosition: number) {
    // 获取当前轨道位置
    const currentPosition = unifiedTrackModule.trackIndexMap.value.get(trackId)
    if (currentPosition === undefined) {
      console.warn(`⚠️ 轨道位置未知，无法移动: ${trackId}`)
      return
    }

    // 检查位置是否真的改变了
    if (currentPosition === newPosition) {
      console.log('ℹ️ 轨道位置未改变，跳过移动')
      return
    }

    const command = new MoveTrackCommand(trackId, currentPosition, newPosition, unifiedTrackModule)
    await unifiedHistoryModule.executeCommand(command)
  }

  /**
   * 带历史记录的选择时间轴项目方法
   * @param itemIds 要操作的项目ID数组
   * @param mode 操作模式：'replace'替换选择，'toggle'切换选择状态
   * @param selectionModule 选择模块实例，提供选择状态和方法
   */
  async function selectTimelineSelectionsWithHistory(
    itemIds: TimelineSelectionId[],
    mode: 'replace' | 'toggle' = 'replace',
  ) {
    const currentSelection = new Set(unifiedSelectionModule.selectedTimelineSelectionIds.value)
    const newSelection = calculateNewSelection(itemIds, mode, currentSelection)

    // 如果选择状态没有变化，不创建历史记录
    if (setsEqual(currentSelection, newSelection)) {
      console.log('🎯 选择状态无变化，跳过历史记录')
      return
    }

    try {
      console.log('🎯 [useHistoryOperations] 选择时间轴项目:', {
        itemIds,
        mode,
        currentSelectionSize: currentSelection.size,
        newSelectionSize: newSelection.size,
      })

      // 创建选择命令
      const command = new SelectTimelineSelectionsCommand(itemIds, mode, unifiedSelectionModule)

      // 执行命令（带历史记录）
      await unifiedHistoryModule.executeCommand(command)

      console.log('✅ [useHistoryOperations] 时间轴项目选择成功')
    } catch (error) {
      console.error('❌ [useHistoryOperations] 时间轴项目选择失败:', error)
      throw error
    }
  }

  /**
   * 计算新的选择状态
   */
  function calculateNewSelection(
    itemIds: TimelineSelectionId[],
    mode: 'replace' | 'toggle',
    currentSelection: Set<TimelineSelectionId>,
  ): Set<TimelineSelectionId> {
    const newSelection = new Set(currentSelection)

    if (mode === 'replace') {
      newSelection.clear()
      itemIds.forEach((id) => newSelection.add(id))
    } else {
      itemIds.forEach((id) => {
        if (newSelection.has(id)) {
          newSelection.delete(id)
        } else {
          newSelection.add(id)
        }
      })
    }

    return newSelection
  }

  /**
   * 检查两个Set是否相等
   */
  function setsEqual(set1: Set<string>, set2: Set<string>): boolean {
    if (set1.size !== set2.size) return false
    for (const item of set1) {
      if (!set2.has(item)) return false
    }
    return true
  }

  async function applyChangePlanWithHistory(plan: ChangePlan) {
    const targetItemIds = new Set(plan.operations.map((operation) => operation.timelineItemId))
    for (const timelineItemId of targetItemIds) {
      if (!getEditableTimelineItemOrWarn(timelineItemId, '应用属性修改计划')) {
        return
      }
    }

    try {
      const command = new ApplyChangePlanCommand(plan, unifiedTimelineModule, {
        seekTo: (nextFrame: number) => {
          console.log('🔍 属性修改计划播放头控制:', nextFrame)
        },
      })

      await unifiedHistoryModule.executeCommand(command)
    } catch (error) {
      console.error('❌ [useHistoryOperations] 属性修改计划执行失败:', error)
      throw error
    }
  }

  /**
   * 带历史记录的清除所有关键帧方法
   * @param timelineItemId 时间轴项目ID
   */
  async function clearAllKeyframesWithHistory(
    timelineItemId: string,
    channel?: AnimationChannelKey,
  ) {
    if (!getEditableTimelineItemOrWarn(timelineItemId, '清除关键帧')) {
      return
    }

    try {
      console.log('🎬 [useHistoryOperations] 清除所有关键帧:', { timelineItemId })

      // 创建清除所有关键帧命令
      const command = new ClearAllKeyframesCommand(timelineItemId, channel, unifiedTimelineModule, {
        seekTo: (frame: number) => {
          console.log('🔍 关键帧操作播放头控制:', frame)
        },
      })

      // 执行命令（带历史记录）
      await unifiedHistoryModule.executeCommand(command)

      console.log('✅ [useHistoryOperations] 所有关键帧清除成功')
    } catch (error) {
      console.error('❌ [useHistoryOperations] 清除所有关键帧失败:', error)
      throw error
    }
  }

  return {
    createDirectoryWithHistory,
    renameDirectoryWithHistory,
    deleteEmptyDirectoryWithHistory,
    renameAssetWithHistory,
    deleteTextAssetWithHistory,
    moveLibraryItemsWithHistory,
    addTimelineItemWithHistory,
    removeTimelineItemWithHistory,
    addCustomEffectItemWithHistory,
    removeCustomEffectItemWithHistory,
    moveCustomEffectItemWithHistory,
    trimCustomEffectItemWithHistory,
    splitCustomEffectItemWithHistory,
    setCustomEffectParamsWithHistory,
    moveTimelineItemWithHistory,
    updatePlaybackRateWithHistory,
    splitTimelineItemAtTimeWithHistory,
    toggleTimelineItemMarkerWithHistory,
    clearTimelineItemMarkersWithHistory,
    updateAIMarksWithHistory,
    setAIMarksModeWithHistory,
    clearAIMarksWithHistory,
    setTimelineAnchorSourceWithHistory,
    setMotionFollowWithHistory,
    setMusicStructureOverlayVisibleWithHistory,
    duplicateTimelineItemWithHistory,
    resizeTimelineItemWithHistory,
    trimTimelineItemWithHistory,
    addTrackWithHistory,
    removeTrackWithHistory,
    renameTrackWithHistory,
    autoArrangeTrackWithHistory,
    toggleTrackVisibilityWithHistory,
    toggleTrackMuteWithHistory,
    moveTrackWithHistory,
    selectTimelineSelectionsWithHistory,
    clearAllKeyframesWithHistory,
    applyChangePlanWithHistory,
  }
}

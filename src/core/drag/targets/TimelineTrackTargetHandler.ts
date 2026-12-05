/**
 * 时间轴轨道拖拽目标处理器
 * 接受：素材项目、时间轴项目
 */

import type {
  DropTargetHandler,
  DropTargetType,
  UnifiedDragData,
  DropTargetInfo,
  TimelineTrackDropTargetInfo,
  MediaItemDragData,
  TimelineItemDragData,
  FolderDragData,
  DropResult,
} from '@/core/types/drag'
import type { VirtualDirectory } from '@/core/directory/types'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { CUSTOM_EFFECT_DIRECTORY_TYPE } from '@/core/custom-effects/types'
import { DropTargetType as TargetType, DragSourceType } from '@/core/types/drag'
import type { UnifiedTimelineModule } from '@/core/modules/UnifiedTimelineModule'
import type { UnifiedSelectionModule } from '@/core/modules/UnifiedSelectionModule'
import type { UnifiedTrackModule } from '@/core/modules/UnifiedTrackModule'
import type { UnifiedTrackData } from '@/core/track/TrackTypes'
import { useTimelineItemOperations } from '@/core/composables/useTimelineItemOperations'
import { alignFramesToFrame } from '@/core/utils/timeUtils'

export class TimelineTrackTargetHandler implements DropTargetHandler {
  readonly targetType: DropTargetType = TargetType.TIMELINE_TRACK

  private timelineItemOperations = useTimelineItemOperations()

  constructor(
    private timelineModule: UnifiedTimelineModule,
    private selectionModule: UnifiedSelectionModule,
    private trackModule: UnifiedTrackModule,
    private customEffects?: {
      getDirectory: (directoryId: string) => VirtualDirectory | undefined
      createItem: (
        effectDirectoryId: string,
        trackId: string,
        startFrame: number,
      ) => Promise<CustomEffectTimelineItemData>
      moveItem: (itemId: string, startFrame: number, trackId: string) => Promise<void>
    },
  ) {}

  canAccept(dragData: UnifiedDragData): boolean {
    // 只接受素材项目和时间轴项目
    return (
      dragData.sourceType === DragSourceType.ASSET ||
      dragData.sourceType === DragSourceType.MEDIA_ITEM ||
      dragData.sourceType === DragSourceType.TIMELINE_ITEM ||
      dragData.sourceType === DragSourceType.FOLDER
    )
  }

  handleDragOver(event: DragEvent, dragData: UnifiedDragData, targetInfo: DropTargetInfo): boolean {
    // 类型检查
    if (targetInfo.targetType !== TargetType.TIMELINE_TRACK) {
      return false
    }

    const trackTargetInfo = targetInfo as TimelineTrackDropTargetInfo

    // 1. 获取目标轨道
    const targetTrack = this.trackModule.getTrack(trackTargetInfo.targetId)
    if (!targetTrack) {
      return false
    }

    // 2. 根据拖拽源类型处理
    if (
      dragData.sourceType === DragSourceType.ASSET ||
      dragData.sourceType === DragSourceType.MEDIA_ITEM
    ) {
      const mediaData = dragData as MediaItemDragData
      if (mediaData.assetKind !== 'media') {
        return false
      }

      // 检查轨道兼容性
      const isCompatible = this.isMediaCompatibleWithTrack(
        mediaData.mediaType || 'unknown',
        targetTrack.type,
      )

      if (!isCompatible) {
        return false
      }

      return true
    } else if (dragData.sourceType === DragSourceType.TIMELINE_ITEM) {
      const timelineData = dragData as TimelineItemDragData
      const customEffectItem = this.timelineModule.getCustomEffectItem(timelineData.timelineItemId)
      if (customEffectItem) {
        return targetTrack.type === 'effect' && Boolean(this.customEffects)
      }

      // 获取时间轴项目信息
      const timelineItem = this.timelineModule.getTimelineItem(timelineData.timelineItemId)
      if (!timelineItem) {
        return false
      }

      // 检查轨道兼容性
      const isCompatible = this.isMediaCompatibleWithTrack(timelineItem.mediaType, targetTrack.type)
      return isCompatible
    } else if (dragData.sourceType === DragSourceType.FOLDER) {
      const folderData = dragData as FolderDragData
      const folder = this.customEffects?.getDirectory(folderData.folderId)
      return (
        targetTrack.type === 'effect' &&
        folder?.type === CUSTOM_EFFECT_DIRECTORY_TYPE &&
        Boolean(this.customEffects)
      )
    }

    return false
  }

  async handleDrop(
    event: DragEvent,
    dragData: UnifiedDragData,
    targetInfo: DropTargetInfo,
  ): Promise<DropResult> {
    // 1. 目标类型检查
    if (targetInfo.targetType !== TargetType.TIMELINE_TRACK) {
      console.error('目标类型不匹配，期望 TIMELINE_TRACK')
      return { success: false }
    }

    const trackTargetInfo = targetInfo as TimelineTrackDropTargetInfo

    // 2. 获取目标轨道
    const targetTrack = this.trackModule.getTrack(trackTargetInfo.targetId)
    if (!targetTrack) {
      console.error('目标轨道不存在')
      return { success: false }
    }

    // 3. 根据拖拽源类型处理
    if (
      dragData.sourceType === DragSourceType.ASSET ||
      dragData.sourceType === DragSourceType.MEDIA_ITEM
    ) {
      const mediaData = dragData as MediaItemDragData
      if (mediaData.assetKind !== 'media') {
        console.warn('文本资产不能放置到时间轴')
        return { success: false }
      }
      return this.handleMediaItemDrop(mediaData, trackTargetInfo, targetTrack)
    } else if (dragData.sourceType === DragSourceType.TIMELINE_ITEM) {
      return this.handleTimelineItemDrop(dragData, trackTargetInfo, targetTrack)
    } else if (dragData.sourceType === DragSourceType.FOLDER) {
      return this.handleCustomEffectDrop(dragData as FolderDragData, trackTargetInfo, targetTrack)
    }

    console.error('不支持的拖拽源类型')
    return { success: false }
  }

  /**
   * 处理素材项目拖拽放置
   */
  private async handleMediaItemDrop(
    mediaData: MediaItemDragData,
    targetInfo: TimelineTrackDropTargetInfo,
    targetTrack: UnifiedTrackData,
  ): Promise<DropResult> {
    // 1. 检查兼容性
    const isCompatible = this.isMediaCompatibleWithTrack(
      mediaData.mediaType || 'unknown',
      targetTrack.type,
    )

    if (!isCompatible) {
      console.error(`${mediaData.mediaType} 类型的素材不能放置到 ${targetTrack.type} 轨道`)
      return { success: false }
    }

    // 2. 计算放置位置（帧数）
    const dropTimeFrames = targetInfo.position.time

    // 3. 对齐到帧边界
    const alignedDropTime = alignFramesToFrame(dropTimeFrames)

    // 4. 确保位置不小于0
    const finalDropTime = Math.max(0, alignedDropTime)

    // 5. 调用 createTimelineItemFromMediaItem 创建片段
    try {
      await this.timelineItemOperations.createTimelineItemFromMediaItem(
        mediaData.assetId,
        finalDropTime,
        targetInfo.targetId,
      )

      console.log(`✅ 成功创建时间轴片段:`, {
        mediaItemId: mediaData.assetId,
        trackId: targetInfo.targetId,
        startTime: finalDropTime,
      })

      return { success: true }
    } catch (error) {
      console.error('创建时间轴片段失败:', error)
      return { success: false }
    }
  }

  /**
   * 处理时间轴项目拖拽放置
   */
  private async handleTimelineItemDrop(
    dragData: UnifiedDragData,
    targetInfo: TimelineTrackDropTargetInfo,
    targetTrack: UnifiedTrackData,
  ): Promise<DropResult> {
    // 类型转换
    const timelineData = dragData as TimelineItemDragData

    const customEffectItem = this.timelineModule.getCustomEffectItem(timelineData.timelineItemId)
    if (customEffectItem) {
      if (targetTrack.type !== 'effect') {
        return { success: false, error: '自定义效果只能放置到效果轨道' }
      }
      if (!this.customEffects) {
        return { success: false, error: '自定义效果服务未初始化' }
      }

      const startFrame = Math.max(0, alignFramesToFrame(targetInfo.position.time))
      try {
        await this.customEffects.moveItem(timelineData.timelineItemId, startFrame, targetTrack.id)
        return { success: true }
      } catch (error) {
        console.error('移动自定义效果项失败:', error)
        return {
          success: false,
          error: error instanceof Error ? error.message : '移动自定义效果项失败',
        }
      }
    }

    // 1. 获取时间轴项目信息
    const timelineItem = this.timelineModule.getTimelineItem(timelineData.timelineItemId)
    if (!timelineItem) {
      console.error('找不到时间轴项目:', timelineData.timelineItemId)
      return { success: false }
    }

    // 2. 检查轨道兼容性
    const isCompatible = this.isMediaCompatibleWithTrack(timelineItem.mediaType, targetTrack.type)

    if (!isCompatible) {
      console.error(`${timelineItem.mediaType} 类型的项目不能放置到 ${targetTrack.type} 轨道`)
      return { success: false }
    }

    // 3. 计算最终位置（考虑拖拽偏移量）
    const dropTimeFrames = targetInfo.position.time
    const alignedDropTime = alignFramesToFrame(dropTimeFrames)
    const finalDropTime = Math.max(0, alignedDropTime)

    // 4. 调用 moveSingleItem 移动项目
    try {
      await this.timelineItemOperations.moveSingleItem(
        timelineData.timelineItemId,
        finalDropTime,
        targetInfo.targetId,
      )

      console.log(`✅ 成功移动时间轴项目:`, {
        timelineItemId: timelineData.timelineItemId,
        trackId: targetInfo.targetId,
        startTime: finalDropTime,
      })

      return { success: true }
    } catch (error) {
      console.error('移动时间轴项目失败:', error)
      return { success: false }
    }
  }

  private async handleCustomEffectDrop(
    folderData: FolderDragData,
    targetInfo: TimelineTrackDropTargetInfo,
    targetTrack: UnifiedTrackData,
  ): Promise<DropResult> {
    if (targetTrack.type !== 'effect') {
      return { success: false, error: '自定义效果只能放置到效果轨道' }
    }
    const folder = this.customEffects?.getDirectory(folderData.folderId)
    if (!folder || folder.type !== CUSTOM_EFFECT_DIRECTORY_TYPE) {
      return { success: false, error: '目标目录不是 custom-effect 效果包' }
    }
    if (!this.customEffects) {
      return { success: false, error: '自定义效果服务未初始化' }
    }

    try {
      const startFrame = Math.max(0, alignFramesToFrame(targetInfo.position.time))
      await this.customEffects.createItem(folder.id, targetInfo.targetId, startFrame)
      return { success: true }
    } catch (error) {
      console.error('创建自定义效果项失败:', error)
      return {
        success: false,
        error: error instanceof Error ? error.message : '创建自定义效果项失败',
      }
    }
  }

  /**
   * 检查素材类型是否与轨道类型兼容
   */
  private isMediaCompatibleWithTrack(mediaType: string, trackType: string): boolean {
    // 视频轨道：接受视频和图片
    if (trackType === 'video') {
      return mediaType === 'video' || mediaType === 'image'
    }

    // 音频轨道：只接受音频
    if (trackType === 'audio') {
      return mediaType === 'audio'
    }

    return false
  }
}

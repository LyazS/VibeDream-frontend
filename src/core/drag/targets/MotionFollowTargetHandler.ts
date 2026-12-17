import type { UnifiedTimelineModule } from '@/core/modules/UnifiedTimelineModule'
import type { MotionFollow } from '@/core/tracking/motionFollow'
import {
  DragSourceType,
  DropTargetType,
  type DropTargetHandler,
  type DropTargetInfo,
  type UnifiedDragData,
} from '@/core/types/drag'

export type SetMotionFollow = (id: string, value: MotionFollow) => Promise<void>

export class MotionFollowTargetHandler implements DropTargetHandler {
  readonly targetType = DropTargetType.MOTION_FOLLOW

  constructor(
    private readonly timeline: Pick<UnifiedTimelineModule, 'getTimelineItem' | 'timelineItems'>,
    private readonly commit: SetMotionFollow,
  ) {}

  canAccept(data: UnifiedDragData) {
    return data.sourceType === DragSourceType.TIMELINE_ITEM && data.itemKind !== 'custom-effect'
  }

  private resolve(data: UnifiedDragData, target: DropTargetInfo) {
    if (target.targetType !== this.targetType || data.sourceType !== DragSourceType.TIMELINE_ITEM)
      return
    const source = this.timeline.getTimelineItem(data.timelineItemId)
    const item = this.timeline.getTimelineItem(target.targetId)
    if (
      !item?.motionFollow?.enabled ||
      item.mediaType === 'audio' ||
      item.timelineStatus !== 'ready' ||
      !source ||
      source.id === item.id ||
      source.mediaType !== 'video' ||
      source.timelineStatus !== 'ready'
    )
      return
    // A disabled binding can be resumed, so it also reserves its dependency.
    if (
      source.motionFollow?.source ||
      this.timeline.timelineItems.value.some(
        (clip) => clip.motionFollow?.source?.clipId === item.id,
      )
    )
      return
    return { source, item }
  }

  handleDragOver(_: DragEvent, data: UnifiedDragData, target: DropTargetInfo) {
    return !!this.resolve(data, target)
  }

  async handleDrop(_: DragEvent, data: UnifiedDragData, target: DropTargetInfo) {
    const result = this.resolve(data, target)
    if (!result) return { success: false }
    const { source, item } = result
    if (item.motionFollow?.source?.clipId !== source.id) {
      await this.commit(item.id, {
        enabled: true,
        source: { clipId: source.id },
      })
    }
    return { success: true }
  }
}

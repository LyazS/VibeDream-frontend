import type { UnifiedTimelineModule } from '@/core/modules/UnifiedTimelineModule'
import { wouldCreateMotionCycle, type MotionFollow } from '@/core/tracking/motionFollow'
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
    private readonly timeline: Pick<UnifiedTimelineModule, 'getTimelineItem'>,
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
      source.mediaType !== 'video' ||
      source.timelineStatus !== 'ready'
    )
      return
    if (wouldCreateMotionCycle(item.id, source.id, this.timeline.getTimelineItem)) return
    return { source, item }
  }

  handleDragOver(_: DragEvent, data: UnifiedDragData, target: DropTargetInfo) {
    return !!this.resolve(data, target)
  }

  async handleDrop(_: DragEvent, data: UnifiedDragData, target: DropTargetInfo) {
    const result = this.resolve(data, target)
    if (!result) return { success: false }
    const { source, item } = result
    if (item.motionFollow && item.motionFollow.source?.clipId !== source.id) {
      await this.commit(item.id, {
        ...item.motionFollow,
        enabled: true,
        sizeReferenceFrame: undefined,
        source: { clipId: source.id },
      })
    }
    return { success: true }
  }
}

import { normalizeSubjectTrackBinding } from '@/core/custom-effects/config'
import type { UnifiedTimelineModule } from '@/core/modules/UnifiedTimelineModule'
import {
  DragSourceType,
  DropTargetType,
  type DropTargetHandler,
  type DropTargetInfo,
  type UnifiedDragData,
} from '@/core/types/drag'
import type { EffectSlotDropDeps } from './EffectParamSlotTargetHandler'

export class EffectSubjectTrackTargetHandler implements DropTargetHandler {
  readonly targetType = DropTargetType.EFFECT_SUBJECT_TRACK

  constructor(
    private readonly timeline: Pick<
      UnifiedTimelineModule,
      'getTimelineItem' | 'getCustomEffectItem'
    >,
    private readonly deps: EffectSlotDropDeps,
  ) {}

  canAccept(data: UnifiedDragData) {
    return data.sourceType === DragSourceType.TIMELINE_ITEM && data.itemKind !== 'custom-effect'
  }

  private resolve(data: UnifiedDragData, target: DropTargetInfo) {
    if (
      target.targetType !== this.targetType ||
      data.sourceType !== DragSourceType.TIMELINE_ITEM ||
      data.itemKind === 'custom-effect'
    )
      return
    const source = this.timeline.getTimelineItem(data.timelineItemId)
    const effect = this.timeline.getCustomEffectItem(target.targetId)
    if (!effect || source?.mediaType !== 'video' || source.timelineStatus !== 'ready') return
    const key = target.paramKey
    if (effect.runtime.subjectTrackParamKeys && !effect.runtime.subjectTrackParamKeys.includes(key))
      return
    return { effect, key, clipId: source.id }
  }

  handleDragOver(_: DragEvent, data: UnifiedDragData, target: DropTargetInfo) {
    return !!this.resolve(data, target)
  }

  async handleDrop(_: DragEvent, data: UnifiedDragData, target: DropTargetInfo) {
    const result = this.resolve(data, target)
    if (!result) return { success: false }
    const { effect, key, clipId } = result
    try {
      const keys =
        effect.runtime.subjectTrackParamKeys ?? (await this.deps.getSubjectTrackKeys?.(effect))
      if (!keys?.includes(key) || this.resolve(data, target)?.effect !== effect)
        return { success: false }
      const before = effect.effectParams ?? {}
      if (normalizeSubjectTrackBinding(before[key])?.clipId !== clipId) {
        await this.deps.setParams(effect.id, { ...before, [key]: { clipId } }, before)
      }
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  }
}

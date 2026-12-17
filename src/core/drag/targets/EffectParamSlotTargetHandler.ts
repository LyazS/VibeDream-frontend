/**
 * 效果参数纹理槽位拖拽目标处理器
 *
 * 接受：时间轴上的视频/图片片段。
 * 拒绝：音频、文本、效果片段（避免递归接管）。
 */

import type {
  DropResult,
  DropTargetHandler,
  DropTargetInfo,
  DropTargetType,
  TimelineItemDragData,
  UnifiedDragData,
} from '@/core/types/drag'
import { DropTargetType as TargetType, DragSourceType } from '@/core/types/drag'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import type { UnifiedTimelineModule } from '@/core/modules/UnifiedTimelineModule'
import { TimelineItemQueries } from '@/core/timelineitem/queries'

export interface EffectSlotDropDeps {
  getSubjectTrackKeys?: (item: CustomEffectTimelineItemData) => Promise<readonly string[]>
  /** 该效果项 config.json 中声明为 `texture` 的参数名。 */
  getSlotParamKeys: (item: CustomEffectTimelineItemData) => Promise<readonly string[]>
  /** 写入槽位；走 SetCustomEffectParamsCommand 的撤销/重做链路。 */
  setParams: (
    itemId: string,
    params: Record<string, unknown>,
    beforeParams?: Record<string, unknown>,
  ) => Promise<void>
}

export class EffectParamSlotTargetHandler implements DropTargetHandler {
  readonly targetType: DropTargetType = TargetType.EFFECT_PARAM_SLOT

  constructor(
    private readonly timelineModule: UnifiedTimelineModule,
    private readonly deps: EffectSlotDropDeps,
  ) {}

  canAccept(dragData: UnifiedDragData): boolean {
    return dragData.sourceType === DragSourceType.TIMELINE_ITEM
  }

  handleDragOver(event: DragEvent, dragData: UnifiedDragData, targetInfo: DropTargetInfo): boolean {
    if (targetInfo.targetType !== TargetType.EFFECT_PARAM_SLOT) return false
    return this.resolveDrop(dragData, targetInfo.targetId, targetInfo.paramKey).ok
  }

  async handleDrop(
    event: DragEvent,
    dragData: UnifiedDragData,
    targetInfo: DropTargetInfo,
  ): Promise<DropResult> {
    if (targetInfo.targetType !== TargetType.EFFECT_PARAM_SLOT) {
      return { success: false }
    }

    const resolved = this.resolveDrop(dragData, targetInfo.targetId, targetInfo.paramKey)
    if (!resolved.ok) {
      return { success: false, error: resolved.error }
    }

    const slotCheck = await this.validateSlotKey(targetInfo.targetId, targetInfo.paramKey)
    if (!slotCheck.ok) {
      return { success: false, error: slotCheck.error }
    }

    const { effectItem, sourceItemId, paramKey } = resolved
    const before = { ...(effectItem.effectParams ?? {}) }
    try {
      await this.deps.setParams(effectItem.id, { ...before, [paramKey]: sourceItemId }, before)
      return { success: true }
    } catch (error) {
      console.error('[custom-effect] 写入纹理槽位失败', error)
      return {
        success: false,
        error: error instanceof Error ? error.message : '写入纹理槽位失败',
      }
    }
  }

  /**
   * 同步校验：拖动源类型、效果项是否存在、源片段是否为视频/图片。
   *
   * canAccept / handleDragOver / handleDrop 都走这里；参数是否为 config.json 声明的
   * texture 参数需要读效果包，属异步校验，只放在 handleDrop 前的 `validateSlotKey`，
   * 避免连续的 dragover 反复读 config.json。
   */
  private resolveDrop(
    dragData: UnifiedDragData,
    effectItemId: string,
    paramKey: string,
  ):
    | { ok: true; effectItem: CustomEffectTimelineItemData; sourceItemId: string; paramKey: string }
    | { ok: false; error: string } {
    if (dragData.sourceType !== DragSourceType.TIMELINE_ITEM) {
      return { ok: false, error: '槽位只接受时间轴片段' }
    }

    const effectItem = this.timelineModule.getCustomEffectItem(effectItemId)
    if (!effectItem) {
      return { ok: false, error: '效果片段不存在' }
    }

    const dragged = dragData as TimelineItemDragData
    if (this.timelineModule.getCustomEffectItem(dragged.timelineItemId)) {
      return { ok: false, error: '不能把效果片段拖进槽位' }
    }

    const sourceItem = this.timelineModule.getTimelineItem(dragged.timelineItemId)
    if (!sourceItem) {
      return { ok: false, error: '源片段不存在' }
    }
    if (
      !TimelineItemQueries.isVideoTimelineItem(sourceItem) &&
      !TimelineItemQueries.isImageTimelineItem(sourceItem)
    ) {
      return { ok: false, error: '槽位只接受视频或图片片段' }
    }

    return { ok: true, effectItem, sourceItemId: sourceItem.id, paramKey }
  }
  /** 写入前的完整校验：参数必须是该效果包声明的 texture 参数。 */
  async validateSlotKey(
    effectItemId: string,
    paramKey: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const effectItem = this.timelineModule.getCustomEffectItem(effectItemId)
    if (!effectItem) return { ok: false, error: '效果片段不存在' }
    try {
      const keys = await this.deps.getSlotParamKeys(effectItem)
      return keys.includes(paramKey) ? { ok: true } : { ok: false, error: '该参数不是纹理槽位' }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : '读取效果包参数失败',
      }
    }
  }
}

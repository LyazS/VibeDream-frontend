import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { AnimatablePropertySchema } from '../schema/animatablePropertySchemas'

/** 只修改当前片段的预览值。与正式提交共用属性校验和音量、混合强度的取值范围。 */
export function setOverlay(
  item: UnifiedTimelineItemData,
  schema: AnimatablePropertySchema,
  value: unknown,
): void {
  if (!schema.supportsTransientOverlay) {
    throw new Error(`Transient overlay is not supported: ${schema.propertyId}`)
  }

  const patch = schema.normalizeDirectValue(value)
  const overlay = item.runtime.overlay
  const target = schema.target
  item.runtime.overlay = { ...overlay, [target]: { ...overlay?.[target], ...patch } }
}

/** 缩放可能同时改变位置和尺寸。只清理当前属性组，保留其他尚未提交的编辑。 */
export function clearOverlay(
  item: UnifiedTimelineItemData,
  schema: AnimatablePropertySchema,
): void {
  const overlay = item.runtime.overlay
  const group = overlay?.[schema.target]
  if (!overlay || !group) return

  for (const field of schema.valueFields) Reflect.deleteProperty(group, field)
  if (!Object.keys(group).length) delete overlay[schema.target]
  if (!overlay.visual && !overlay.audio) delete item.runtime.overlay
}

import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { visualPositionSchema } from '../schema/animatablePropertySchemas'
import { clearOverlay, setOverlay } from './overlay'

interface PositionOverlayEntry {
  x?: number
  y?: number
}

export function setVisualPositionOverlay(
  item: UnifiedTimelineItemData,
  patch: PositionOverlayEntry,
): void {
  setOverlay(item, visualPositionSchema, patch)
}

export function getVisualPositionOverlay(
  item: UnifiedTimelineItemData,
): PositionOverlayEntry | undefined {
  const visual = item.runtime.overlay?.visual
  if (visual?.x === undefined && visual?.y === undefined) return undefined
  return { x: visual.x, y: visual.y }
}

export function clearVisualPositionOverlay(item: UnifiedTimelineItemData): void {
  clearOverlay(item, visualPositionSchema)
}

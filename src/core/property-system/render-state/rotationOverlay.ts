import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { visualRotationSchema } from '../schema/animatablePropertySchemas'
import { clearOverlay, setOverlay } from './overlay'

interface RotationOverlayEntry {
  rotation: number
}

export function setVisualRotationOverlay(item: UnifiedTimelineItemData, rotation: number): void {
  setOverlay(item, visualRotationSchema, rotation)
}

export function getVisualRotationOverlay(
  item: UnifiedTimelineItemData,
): RotationOverlayEntry | undefined {
  const rotation = item.runtime.overlay?.visual?.rotation
  return rotation === undefined ? undefined : { rotation }
}

export function clearVisualRotationOverlay(item: UnifiedTimelineItemData): void {
  clearOverlay(item, visualRotationSchema)
}

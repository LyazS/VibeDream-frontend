import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { visualBlendIntensitySchema } from '../schema/animatablePropertySchemas'
import { clearOverlay, setOverlay } from './overlay'

interface BlendIntensityOverlayEntry {
  blendIntensity: number
}

export function setVisualBlendIntensityOverlay(
  item: UnifiedTimelineItemData,
  blendIntensity: number,
): void {
  setOverlay(item, visualBlendIntensitySchema, blendIntensity)
}

export function getVisualBlendIntensityOverlay(
  item: UnifiedTimelineItemData,
): BlendIntensityOverlayEntry | undefined {
  const blendIntensity = item.runtime.overlay?.visual?.blendIntensity
  return blendIntensity === undefined ? undefined : { blendIntensity }
}

export function clearVisualBlendIntensityOverlay(item: UnifiedTimelineItemData): void {
  clearOverlay(item, visualBlendIntensitySchema)
}

import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { visualSizeSchema } from '../schema/animatablePropertySchemas'
import { clearOverlay, setOverlay } from './overlay'

interface SizeOverlayEntry {
  width?: number
  height?: number
}

export function setVisualSizeOverlay(item: UnifiedTimelineItemData, patch: SizeOverlayEntry): void {
  setOverlay(item, visualSizeSchema, patch)
}

export function getVisualSizeOverlay(item: UnifiedTimelineItemData): SizeOverlayEntry | undefined {
  const visual = item.runtime.overlay?.visual
  if (visual?.width === undefined && visual?.height === undefined) return undefined
  return { width: visual.width, height: visual.height }
}

export function clearVisualSizeOverlay(item: UnifiedTimelineItemData): void {
  clearOverlay(item, visualSizeSchema)
}

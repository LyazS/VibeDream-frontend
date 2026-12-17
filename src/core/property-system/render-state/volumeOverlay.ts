import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { audioVolumeSchema } from '../schema/animatablePropertySchemas'
import { clearOverlay, setOverlay } from './overlay'

interface VolumeOverlayEntry {
  volume: number
}

export function setAudioVolumeOverlay(item: UnifiedTimelineItemData, volume: number): void {
  setOverlay(item, audioVolumeSchema, volume)
}

export function getAudioVolumeOverlay(
  item: UnifiedTimelineItemData,
): VolumeOverlayEntry | undefined {
  return item.runtime.overlay?.audio
}

export function clearAudioVolumeOverlay(item: UnifiedTimelineItemData): void {
  clearOverlay(item, audioVolumeSchema)
}

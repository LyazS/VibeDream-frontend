import type { VideoMediaItem } from '@/core/mediaitem/types'
import { DEFAULT_BLEND_MODE } from '@/core/timelineitem/model/blendMode'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'

/** Browser fixtures may create ready clips only after importing and decoding the source. */
export function videoClip(
  media: VideoMediaItem,
  clipStartTime: number,
  clipEndTime: number,
  id: string,
  trackId: string,
): UnifiedTimelineItemData<'video'> {
  const bunny = media.runtime.bunny
  if (!bunny?.originalWidth || !bunny.originalHeight) throw new Error('Expected decoded video')
  return {
    id,
    trackId,
    itemKind: 'media',
    mediaItemId: media.id,
    mediaType: 'video',
    timelineStatus: 'ready',
    timeRange: {
      timelineStartTime: 0,
      timelineEndTime: clipEndTime - clipStartTime,
      clipStartTime,
      clipEndTime,
    },
    baseRenderConfig: {
      visual: {
        x: 0,
        y: 0,
        width: bunny.originalWidth,
        height: bunny.originalHeight,
        rotation: 0,
        blendIntensity: 1,
        blendMode: DEFAULT_BLEND_MODE,
        proportionalScale: true,
      },
      audio: { volume: 1, isMuted: false },
    },
    runtime: { isInitialized: true },
  }
}

// ==================== 配置访问函数 ====================

import type { MediaType } from '@/core/mediaitem'
import type {
  AudioProps,
  TimelineBaseRenderConfig,
  UnifiedTimelineItemData,
  VisualProps,
} from '@/core/timelineitem/model/timelineItem'
import { hasAudioProperties, hasVisualProperties } from './guards'

export function getBaseRenderConfig<T extends MediaType>(
  item: UnifiedTimelineItemData<T>,
): TimelineBaseRenderConfig<T> {
  return item.baseRenderConfig
}

function getTypedVisualRenderConfig(
  item: UnifiedTimelineItemData<'video'> | UnifiedTimelineItemData<'image'>,
): VisualProps {
  return item.baseRenderConfig.visual
}

function getTypedAudioRenderConfig(
  item: UnifiedTimelineItemData<'video'> | UnifiedTimelineItemData<'audio'>,
): AudioProps {
  return item.baseRenderConfig.audio
}

export function getBaseVisualConfig(
  item: UnifiedTimelineItemData<MediaType>,
): VisualProps | undefined {
  if (!hasVisualProperties(item)) return undefined
  return getTypedVisualRenderConfig(item)
}

export function getBaseAudioConfig(
  item: UnifiedTimelineItemData<MediaType>,
): AudioProps | undefined {
  if (!hasAudioProperties(item)) return undefined
  return getTypedAudioRenderConfig(item)
}

export function getMergedRenderConfig<T extends MediaType>(
  item: UnifiedTimelineItemData<T>,
): TimelineBaseRenderConfig<T> {
  return item.runtime.renderConfig || item.baseRenderConfig
}

export function getResolvedRenderConfig<T extends MediaType>(
  item: UnifiedTimelineItemData<T>,
): TimelineBaseRenderConfig<T> {
  const config = getMergedRenderConfig(item)
  const overlay = item.runtime.overlay
  if (!overlay) return config

  return {
    ...config,
    ...('visual' in config &&
      overlay.visual && { visual: { ...config.visual, ...overlay.visual } }),
    ...('audio' in config && overlay.audio && { audio: { ...config.audio, ...overlay.audio } }),
  }
}

/** Only composition and picking use world coordinates. Drag/resize sessions apply local deltas. */
export function getCanvasVisual(
  item: UnifiedTimelineItemData<'image'> | UnifiedTimelineItemData<'video'>,
) {
  const visual = getResolvedRenderConfig(item).visual
  const origin = item.runtime.motion?.origin
  const scale = item.runtime.motion?.scale ?? 1
  return origin
    ? {
        ...visual,
        x: visual.x + origin.x,
        y: visual.y + origin.y,
        width: visual.width * scale,
        height: visual.height * scale,
      }
    : visual
}

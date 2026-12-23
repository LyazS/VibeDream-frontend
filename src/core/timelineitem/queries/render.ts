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

export function getResolvedRenderConfig<T extends MediaType>(
  item: UnifiedTimelineItemData<T>,
): TimelineBaseRenderConfig<T> {
  const config = item.baseRenderConfig
  const overlay = item.runtime.overlay
  if (!overlay) return config

  return {
    ...config,
    ...('visual' in config &&
      overlay.visual && { visual: { ...config.visual, ...overlay.visual } }),
    ...('audio' in config && overlay.audio && { audio: { ...config.audio, ...overlay.audio } }),
  }
}

export function getCanvasVisual(
  item: UnifiedTimelineItemData<'image'> | UnifiedTimelineItemData<'video'>,
) {
  return getResolvedRenderConfig(item).visual
}

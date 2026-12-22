/**
 * 媒体片段渲染配置。
 */

import type { MediaType } from '@/core/mediaitem'
import type { BlendMode } from './blendMode'

export interface VisualProps {
  x: number
  y: number
  width: number
  height: number
  rotation: number
  blendIntensity: number
  blendMode: BlendMode
  proportionalScale: boolean
}

export interface AudioProps {
  volume: number
  isMuted: boolean
}

export type TimelineBaseRenderConfigMap = {
  video: {
    visual: VisualProps
    audio: AudioProps
  }
  image: {
    visual: VisualProps
  }
  audio: {
    audio: AudioProps
  }
}

export type TimelineBaseRenderConfig<T extends MediaType> = TimelineBaseRenderConfigMap[T]

export type VideoMediaConfig = TimelineBaseRenderConfig<'video'>
export type ImageMediaConfig = TimelineBaseRenderConfig<'image'>
export type AudioMediaConfig = TimelineBaseRenderConfig<'audio'>

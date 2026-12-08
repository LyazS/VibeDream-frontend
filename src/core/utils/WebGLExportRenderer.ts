import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { VisualFrame } from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { TimelineWebGLRenderer } from '@/core/webgl2/renderer/TimelineWebGLRenderer'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { MediaType } from '@/core/mediaitem/types'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'

interface WebGLExportRendererOptions {
  width: number
  height: number
  getTrack: (trackId: string) => { isVisible: boolean } | undefined
  getMediaItem: (mediaItemId: string) => UnifiedMediaItemData | undefined
  trackIndexMap: () => Map<string, number>
}

/**
 * 导出专用的 WebGL 渲染封装。
 *
 * 负责：
 * - 创建离屏 canvas
 * - 复用 TimelineWebGLRenderer 输出每一帧
 * - 为 CanvasSource 提供可编码的画布
 */
export class WebGLExportRenderer {
  readonly canvas: HTMLCanvasElement
  private readonly renderer: TimelineWebGLRenderer

  constructor(options: WebGLExportRendererOptions) {
    this.canvas = document.createElement('canvas')
    this.canvas.width = options.width
    this.canvas.height = options.height

    this.renderer = new TimelineWebGLRenderer({
      canvas: this.canvas,
      getTrack: options.getTrack,
      getMediaItem: options.getMediaItem,
      trackIndexMap: options.trackIndexMap,
    })
  }

  async render(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    currentFrame: number,
    visualFrames: ReadonlyMap<string, VisualFrame>,
    customEffectItems: CustomEffectTimelineItemData[] = [],
  ): Promise<void> {
    await this.renderer.render(timelineItems, currentFrame, visualFrames, customEffectItems)
  }

  prepareRenderChains(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    customEffectItems: CustomEffectTimelineItemData[],
  ): void {
    this.renderer.prepareRenderChains(timelineItems, customEffectItems)
  }

  async compileCustomEffects(
    items: readonly CustomEffectTimelineItemData[],
    signal: AbortSignal,
  ): Promise<void> {
    await this.renderer.compileCustomEffects(items, signal)
  }

  dispose(): void {
    this.renderer.dispose()
  }
}

import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { VisualFrame } from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { TimelineWebGLRenderer } from '@/core/webgl2/renderer/TimelineWebGLRenderer'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { MediaType } from '@/core/mediaitem/types'
import type {
  CustomEffectPackage,
  CustomEffectTimelineItemData,
  RecompilePreviewPackage,
} from '@/core/custom-effects/types'
import {
  CustomEffectCompilationError,
  type CustomEffectCompilationFailure,
} from '@/core/custom-effects/compilationError'
import { abortable } from './abortable'

interface WebGLExportRendererOptions {
  onCleanupError?: (error: unknown) => void
  width: number
  /** 工程坐标尺寸，默认与输出一致。 */
  projectSize?: { width: number; height: number }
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
  private readonly snapshots = new Map<string, CustomEffectPackage>()

  constructor(options: WebGLExportRendererOptions) {
    this.canvas = document.createElement('canvas')
    this.canvas.width = options.width
    this.canvas.height = options.height

    try {
      this.renderer = new TimelineWebGLRenderer({
        canvas: this.canvas,
        onCleanupError: options.onCleanupError,
        failOnEffectError: true,
        projectSize: options.projectSize,
        getTrack: options.getTrack,
        getMediaItem: options.getMediaItem,
        trackIndexMap: options.trackIndexMap,
      })
    } catch (error) {
      this.releaseContext()
      throw error
    }
  }

  async render(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    currentFrame: number,
    visualFrames: ReadonlyMap<string, VisualFrame>,
    customEffectItems: CustomEffectTimelineItemData[] = [],
    signal?: AbortSignal,
  ): Promise<void> {
    await this.renderer.render(timelineItems, currentFrame, visualFrames, customEffectItems, signal)
  }

  prepareRenderChains(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    customEffectItems: CustomEffectTimelineItemData[],
  ): void {
    this.renderer.prepareRenderChains(timelineItems, customEffectItems)
  }

  /**
   * 编译传入的效果项。离屏调用方按截帧范围与轨道可见性收窄 `items`，
   * 因此这里只会为真正出现在截图里的效果包做一次重建。
   */
  async compileCustomEffects(
    items: readonly CustomEffectTimelineItemData[],
    signal: AbortSignal,
    recompilePreviewPackage?: RecompilePreviewPackage,
  ): Promise<void> {
    // 同一会话按目录固定快照，后续跳帧命中同包的其他项时仍使用同一份文件。
    const failures: CustomEffectCompilationFailure[] = []
    for (const directoryId of new Set(items.map((item) => item.effectDirectoryId))) {
      signal.throwIfAborted()
      if (this.snapshots.has(directoryId)) continue
      if (!recompilePreviewPackage) throw new Error('未提供预览效果包编译接口')
      const result = await abortable(
        recompilePreviewPackage(directoryId, 'offscreen', signal),
        signal,
      )
      for (const failure of result.failures) failures.push({ ...failure, directoryId })
      if (result.failures.length === 0) {
        if (!result.snapshot) throw new Error(`未取得效果包快照: ${directoryId}`)
        this.snapshots.set(directoryId, result.snapshot)
      }
    }
    if (failures.length) throw new CustomEffectCompilationError(failures)
    await this.renderer.compileCustomEffects(items, signal, this.snapshots)
  }

  dispose(): void {
    this.snapshots.clear()
    try {
      this.renderer.dispose()
    } finally {
      this.releaseContext()
    }
  }

  // 画布只归本次离屏任务所有，避免连续截帧耗尽浏览器的上下文配额。
  private releaseContext(): void {
    this.canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

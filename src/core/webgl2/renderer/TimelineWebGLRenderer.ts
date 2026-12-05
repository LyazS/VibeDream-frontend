import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { MediaType, UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { CustomEffectRegistry } from '@/core/custom-effects/CustomEffectRegistry'
import { WebGL2Runtime } from '@/core/webgl2/runtime/WebGL2Runtime'
import { ClearMainPass } from '@/core/webgl2/passes/ClearMainPass'
import { PresentPass } from '@/core/webgl2/passes/PresentPass'
import { CustomEffectPass } from '@/core/webgl2/passes/CustomEffectPass'
import { getVisibleRenderableItems } from '@/core/webgl2/utils/RenderItemVisibility'
import { ChainBuilder, type VisualTimelineItem } from '@/core/webgl2/chains/ChainBuilder'
import { TimelineRenderChainAdapter } from '@/core/webgl2/chains/TimelineRenderChainAdapter'
import { SourceTextureUploader } from '@/core/webgl2/renderer/SourceTextureUploader'
import type { RenderPassContext } from '@/core/webgl2/renderchain/RenderPassContext'
import type { VisualFrame } from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import { RENDERER_FPS } from '@/core/mediabunny/constant'

interface TimelineWebGLRendererOptions {
  canvas: HTMLCanvasElement
  getTrack: (trackId: string) => { isVisible: boolean } | undefined
  getMediaItem: (mediaItemId: string) => UnifiedMediaItemData | undefined
  trackIndexMap: () => Map<string, number>
  getSelectedTimelineItemId?: () => string | null
}

type VisualRenderQueueEntry =
  | { kind: 'media'; item: UnifiedTimelineItemData<MediaType>; trackIndex: number }
  | { kind: 'custom-effect'; item: CustomEffectTimelineItemData; trackIndex: number }

export class TimelineWebGLRenderer {
  private readonly runtime: WebGL2Runtime
  private readonly clearPass: ClearMainPass
  private readonly presentPass: PresentPass
  private readonly sourceUploader: SourceTextureUploader
  private readonly chainAdapter: TimelineRenderChainAdapter
  private readonly effectRegistry: CustomEffectRegistry
  private readonly effectPasses = new Map<string, CustomEffectPass>()

  constructor(private readonly options: TimelineWebGLRendererOptions) {
    this.runtime = new WebGL2Runtime(options.canvas)
    this.clearPass = new ClearMainPass()
    this.presentPass = new PresentPass(this.runtime.programs)
    this.sourceUploader = new SourceTextureUploader(this.runtime)
    const chainBuilder = new ChainBuilder({
      programs: this.runtime.programs,
      targets: this.runtime.targets,
      getSourceTextureId: (itemId) => this.sourceUploader.getTextureIdForItem(itemId),
      getMediaItem: options.getMediaItem,
    })
    this.chainAdapter = new TimelineRenderChainAdapter(chainBuilder)
    this.effectRegistry = new CustomEffectRegistry(this.runtime.gl)
  }

  async render(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    currentFrame: number,
    visualFrames: ReadonlyMap<string, VisualFrame>,
    customEffectItems: CustomEffectTimelineItemData[] = [],
  ): Promise<void> {
    const mainTarget = this.runtime.targets.ensureMainTarget(
      this.options.canvas.width,
      this.options.canvas.height,
    )
    const ctx: RenderPassContext = {
      gl: this.runtime.gl,
      runtime: this.runtime,
      textures: this.runtime.textures,
      targets: this.runtime.targets,
      frame: currentFrame,
      fps: RENDERER_FPS,
      canvasWidth: this.options.canvas.width,
      canvasHeight: this.options.canvas.height,
      mainTarget,
    }

    this.clearPass.render(ctx)

    const selectedTimelineItemId = this.options.getSelectedTimelineItemId?.() ?? null
    const selectedBoundaryItem = selectedTimelineItemId
      ? (timelineItems.find(
          (item) =>
            item.id === selectedTimelineItemId && currentFrame === item.timeRange.timelineEndTime,
        ) ?? null)
      : null
    const visibleItems = getVisibleRenderableItems(timelineItems, {
      currentFrame,
      canvasWidth: this.options.canvas.width,
      canvasHeight: this.options.canvas.height,
      visualFrames,
      getTrack: this.options.getTrack,
      getMediaItem: this.options.getMediaItem,
      trackIndexMap: this.options.trackIndexMap(),
      selectedBoundaryItemId: selectedBoundaryItem?.id ?? null,
      selectedBoundaryTrackId: selectedBoundaryItem?.trackId ?? null,
    })

    const renderQueue: VisualRenderQueueEntry[] = visibleItems
      .filter(
        (item) =>
          TimelineItemQueries.isVideoTimelineItem(item) ||
          TimelineItemQueries.isImageTimelineItem(item),
      )
      .map((item) => ({
        kind: 'media' as const,
        item,
        trackIndex: this.options.trackIndexMap().get(item.trackId) ?? -Infinity,
      }))

    for (const item of customEffectItems) {
      const track = this.options.getTrack(item.trackId)
      if (!track?.isVisible) continue

      const selectedBoundary =
        selectedTimelineItemId === item.id && currentFrame === item.timeRange.timelineEndTime
      if (
        !selectedBoundary &&
        (currentFrame < item.timeRange.timelineStartTime ||
          currentFrame >= item.timeRange.timelineEndTime)
      ) {
        continue
      }

      renderQueue.push({
        kind: 'custom-effect',
        item,
        trackIndex: this.options.trackIndexMap().get(item.trackId) ?? -Infinity,
      })
    }

    renderQueue.sort((left, right) => {
      if (left.trackIndex !== right.trackIndex) return left.trackIndex - right.trackIndex
      return left.item.timeRange.timelineStartTime - right.item.timeRange.timelineStartTime
    })

    for (const entry of renderQueue) {
      if (entry.kind === 'media') {
        this.sourceUploader.ensureTextureForItem(entry.item, visualFrames)
        await this.chainAdapter.getChain(entry.item as VisualTimelineItem).render(ctx)
      } else {
        await this.getEffectPass(entry.item).render(ctx)
      }
    }

    this.presentPass.render(ctx)
  }

  prepareRenderChains(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    customEffectItems: CustomEffectTimelineItemData[] = [],
  ): void {
    for (const item of timelineItems) {
      if (
        TimelineItemQueries.isVideoTimelineItem(item) ||
        TimelineItemQueries.isImageTimelineItem(item)
      ) {
        this.chainAdapter.prepareChain(item)
      }
    }

    for (const item of customEffectItems) {
      if (item.timelineStatus === 'ready' && item.runtime.effectInstance) continue
      if (item.timelineStatus === 'error' && item.runtime.error) continue

      item.timelineStatus = 'loading'
      void this.effectRegistry
        .ensureInstance(item)
        .then((instance) => {
          item.runtime.effectInstance = instance
          item.timelineStatus = 'ready'
          item.runtime.error = undefined
        })
        .catch((error) => {
          item.timelineStatus = 'error'
          item.runtime.error = error instanceof Error ? error.message : String(error)
        })
    }
  }

  clear(): void {
    const gl = this.runtime.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, this.options.canvas.width, this.options.canvas.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  disposeCustomEffectItem(itemId: string): void {
    this.effectPasses.delete(itemId)
    this.effectRegistry.disposeItem(itemId)
  }

  resetCustomEffects(): void {
    this.effectPasses.clear()
    this.effectRegistry.dispose()
  }

  dispose(): void {
    this.chainAdapter.dispose()
    this.effectPasses.clear()
    this.effectRegistry.dispose()
    this.sourceUploader.dispose()
    this.runtime.dispose()
  }

  private getEffectPass(item: CustomEffectTimelineItemData): CustomEffectPass {
    const existing = this.effectPasses.get(item.id)
    if (existing) return existing
    const pass = new CustomEffectPass(item, this.effectRegistry)
    this.effectPasses.set(item.id, pass)
    return pass
  }
}

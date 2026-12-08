import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { MediaType, UnifiedMediaItemData } from '@/core/mediaitem/types'
import type {
  CustomEffectCompileResult,
  CustomEffectTimelineItemData,
} from '@/core/custom-effects/types'
import type { VisualFrame } from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { CustomEffectRegistry } from '@/core/custom-effects/CustomEffectRegistry'
import { WebGL2Runtime } from '@/core/webgl2/runtime/WebGL2Runtime'
import { ClearMainPass } from '@/core/webgl2/passes/ClearMainPass'
import { PresentPass } from '@/core/webgl2/passes/PresentPass'
import { CustomEffectPass } from '@/core/webgl2/passes/CustomEffectPass'
import { getVisibleRenderableItems } from '@/core/webgl2/utils/RenderItemVisibility'
import { ChainBuilder, type VisualTimelineItem } from '@/core/webgl2/chains/ChainBuilder'
import { TimelineRenderChainAdapter } from '@/core/webgl2/chains/TimelineRenderChainAdapter'
import { SourceTextureUploader } from '@/core/webgl2/renderer/SourceTextureUploader'
import { SlotTextureBinder } from '@/core/webgl2/renderer/SlotTextureBinder'
import {
  collectRetainedSlotSources,
  isEffectItemActiveAtFrame,
  planEffectSlots,
  type EffectSlotBinding,
} from '@/core/webgl2/utils/EffectSlotPlan'
import type { RenderPassContext } from '@/core/webgl2/renderchain/RenderPassContext'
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
  | {
      kind: 'custom-effect'
      item: CustomEffectTimelineItemData
      trackIndex: number
      slotBindings: readonly EffectSlotBinding[]
    }

export class TimelineWebGLRenderer {
  private readonly runtime: WebGL2Runtime
  private readonly clearPass: ClearMainPass
  private readonly presentPass: PresentPass
  private readonly sourceUploader: SourceTextureUploader
  private readonly chainAdapter: TimelineRenderChainAdapter
  private readonly slotBinder: SlotTextureBinder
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
    this.slotBinder = new SlotTextureBinder({
      runtime: this.runtime,
      sourceUploader: this.sourceUploader,
      getMediaItem: options.getMediaItem,
      getTrack: options.getTrack,
    })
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

    const timelineItemsById = new Map<string, UnifiedTimelineItemData<MediaType>>(
      timelineItems.map((item) => [item.id, item]),
    )
    const selectedTimelineItemId = this.options.getSelectedTimelineItemId?.() ?? null
    const selectedBoundaryItem = selectedTimelineItemId
      ? (timelineItems.find(
          (item) =>
            item.id === selectedTimelineItemId && currentFrame === item.timeRange.timelineEndTime,
        ) ?? null)
      : null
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
      visualFrames,
      getTimelineItem: (itemId) => timelineItemsById.get(itemId),
      getTrack: this.options.getTrack,
      selectedBoundaryItemId: selectedBoundaryItem?.id ?? null,
    }

    this.clearPass.render(ctx)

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

    const isSelectedBoundary = (item: CustomEffectTimelineItemData): boolean =>
      selectedTimelineItemId === item.id && currentFrame === item.timeRange.timelineEndTime
    const isTrackVisible = (trackId: string): boolean =>
      this.options.getTrack(trackId)?.isVisible === true
    // 只为「本帧活跃」的效果项判断槽位：error / 时间范围外 / 轨道隐藏的效果项既不渲染
    // 也不接管片段，不需要（也不应该）为它们等编译。
    const activeEffectItems = customEffectItems.filter((item) =>
      isEffectItemActiveAtFrame(item, currentFrame, {
        isTrackVisible: isTrackVisible(item.trackId),
        selectedBoundary: isSelectedBoundary(item),
      }),
    )
    await this.ensureSlotParamKeys(activeEffectItems)
    const slotPlan = planEffectSlots({
      currentFrame,
      effectItems: activeEffectItems,
      isTrackVisible,
      getSlotParamKeys: (item) => item.runtime.slotParamKeys ?? [],
      getTimelineItem: (itemId) => timelineItemsById.get(itemId),
      isSelectedBoundary,
      selectedBoundaryItemId: selectedBoundaryItem?.id ?? null,
    })

    // 被接管的片段这一帧完全只在效果 pass 里出现，主屏不再画它，因此不会重影。
    const renderQueue: VisualRenderQueueEntry[] = visibleItems
      .filter((item) => !slotPlan.takeoverItemIds.has(item.id))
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

    for (const entry of slotPlan.entries) {
      renderQueue.push({
        kind: 'custom-effect',
        item: entry.effectItem,
        trackIndex: this.options.trackIndexMap().get(entry.effectItem.trackId) ?? -Infinity,
        slotBindings: entry.bindings,
      })
    }

    renderQueue.sort((left, right) => {
      if (left.trackIndex !== right.trackIndex) return left.trackIndex - right.trackIndex
      return left.item.timeRange.timelineStartTime - right.item.timeRange.timelineStartTime
    })

    // 槽位解析只在本次渲染内复用：暂停时同一帧号会反复渲染，缓存必须每轮重置才能对上编辑。
    this.slotBinder.beginRender()

    for (const entry of renderQueue) {
      if (entry.kind === 'media') {
        this.sourceUploader.ensureTextureForItem(entry.item, visualFrames)
        await this.chainAdapter.getChain(entry.item as VisualTimelineItem).render(ctx)
      } else {
        await this.getEffectPass(entry.item).render(ctx, entry.slotBindings)
      }
    }

    this.presentPass.render(ctx)

    // 只保留仍被某个效果项「声明为 texture 的参数」引用的源片段：槽位被清空或改绑后，
    // rotate pass 与 `item:<id>:rotated` 这张整幅 target 应该随之释放，而不是等片段被删除。
    this.slotBinder.retainSources(
      collectRetainedSlotSources(customEffectItems, (itemId) => timelineItemsById.has(itemId)),
    )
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
      void this.effectRegistry.ensureInstance(item).catch(() => undefined)
    }
  }

  /** 显式丢弃效果包缓存并重建该目录下的所有时间轴项。 */
  async recompileCustomEffectPackage(
    directoryId: string,
    customEffectItems: CustomEffectTimelineItemData[],
  ): Promise<CustomEffectCompileResult> {
    return this.effectRegistry.recompilePackage(directoryId, customEffectItems)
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
    this.slotBinder.dispose()
    this.sourceUploader.dispose()
    this.runtime.dispose()
  }

  /**
   * 保证本帧活跃效果项的槽位参数名已知。
   *
   * 参数名由编译链路写进 `item.runtime.slotParamKeys`；这里只为「活跃但还没编译」的项
   * 等待编译，因为计划必须在 pass 之前算出来：否则计划会认为这项没有槽位、pass 用空
   * bindings 执行，Lua 请求的槽位纹理在 `WebGLExecutor` 里找不到宿主纹理而直接报错。
   *
   * 等待的是 pass 里本来就要等的同一个编译 Promise；编译失败时项会被标记 error、
   * 不再进入接管计划，因此这里吞掉错误即可，不单独读 `config.json`。
   */
  private async ensureSlotParamKeys(
    customEffectItems: readonly CustomEffectTimelineItemData[],
  ): Promise<void> {
    const pending = customEffectItems.filter((item) => !item.runtime.slotParamKeys)
    if (pending.length === 0) return
    await Promise.all(
      pending.map((item) => this.effectRegistry.ensureInstance(item).catch(() => undefined)),
    )
  }

  private getEffectPass(item: CustomEffectTimelineItemData): CustomEffectPass {
    const existing = this.effectPasses.get(item.id)
    if (existing) return existing
    const pass = new CustomEffectPass(item, this.effectRegistry, this.slotBinder)
    this.effectPasses.set(item.id, pass)
    return pass
  }
}

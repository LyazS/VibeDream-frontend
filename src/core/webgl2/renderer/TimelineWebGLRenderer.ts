import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { MediaType, UnifiedMediaItemData } from '@/core/mediaitem/types'
import type {
  CustomEffectCompileResult,
  CustomEffectPackage,
  CustomEffectTimelineItemData,
} from '@/core/custom-effects/types'
import type { VisualFrame } from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { isCustomEffectItemVisibleAtFrame } from '@/core/custom-effects/timing'
import { CustomEffectRegistry } from '@/core/custom-effects/CustomEffectRegistry'
import {
  CustomEffectCompilationError,
  type CustomEffectCompilationFailure,
} from '@/core/custom-effects/compilationError'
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
  failOnEffectError?: boolean
  onCleanupError?: (error: unknown) => void
  canvas: HTMLCanvasElement
  /** 工程坐标尺寸，默认与输出一致。 */
  projectSize?: { width: number; height: number }
  getTrack: (trackId: string) => { isVisible: boolean } | undefined
  getMediaItem: (mediaItemId: string) => UnifiedMediaItemData | undefined
  trackIndexMap: () => Map<string, number>
  getSelectedTimelineItemId?: () => string | null
}

type VisualRenderQueueEntry =
  | { kind: 'media'; item: VisualTimelineItem; trackIndex: number }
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
  private effectGeneration = 0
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
      getMediaItem: options.getMediaItem,
    })
    this.effectRegistry = new CustomEffectRegistry(this.runtime.gl, options.onCleanupError)
  }

  /** 只有完整呈现的帧才能用于预览复制。 */
  async render(
    timelineItems: UnifiedTimelineItemData<MediaType>[],
    currentFrame: number,
    visualFrames: ReadonlyMap<string, VisualFrame>,
    customEffectItems: CustomEffectTimelineItemData[] = [],
    signal?: AbortSignal,
  ): Promise<boolean> {
    signal?.throwIfAborted()
    // 删除或重置可能发生在编译、绘制的等待中。旧帧不得重新创建已经移除的实例。
    const generation = this.effectGeneration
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
    const trackIndexMap = this.options.trackIndexMap()
    const sourceTextureIds = new Map<string, string>()
    const ctx: RenderPassContext = {
      failOnEffectError: this.options.failOnEffectError,
      gl: this.runtime.gl,
      runtime: this.runtime,
      textures: this.runtime.textures,
      targets: this.runtime.targets,
      frame: currentFrame,
      projectSize: this.options.projectSize,
      fps: RENDERER_FPS,
      canvasWidth: this.options.canvas.width,
      canvasHeight: this.options.canvas.height,
      mainTarget,
      sourceTextureIds,
      getTimelineItem: (itemId) => timelineItemsById.get(itemId),
      getTrack: this.options.getTrack,
      selectedBoundaryItemId: selectedBoundaryItem?.id ?? null,
    }

    this.clearPass.render(ctx)

    const visibleItems = getVisibleRenderableItems(timelineItems, {
      currentFrame,
      canvasWidth: ctx.projectSize?.width ?? ctx.canvasWidth,
      canvasHeight: ctx.projectSize?.height ?? ctx.canvasHeight,
      visualFrames,
      getTrack: this.options.getTrack,
      getMediaItem: this.options.getMediaItem,
      trackIndexMap,
      selectedBoundaryItemId: selectedBoundaryItem?.id ?? null,
      selectedBoundaryTrackId: selectedBoundaryItem?.trackId ?? null,
    })

    const isTrackVisible = (trackId: string): boolean =>
      this.options.getTrack(trackId)?.isVisible === true
    // 只为「本帧活跃」的效果项判断槽位：error / 时间范围外 / 轨道隐藏的效果项既不渲染
    // 也不接管片段，不需要（也不应该）为它们等编译。
    const activeEffectItems = customEffectItems.filter((item) => {
      const visible = isTrackVisible(item.trackId)
      // 复用截帧会话时，之前失败的实例不能在后续命中帧被静默跳过。
      if (
        this.options.failOnEffectError &&
        visible &&
        item.timelineStatus === 'error' &&
        isCustomEffectItemVisibleAtFrame(item, currentFrame)
      ) {
        throw new Error(`效果项 ${item.id} 渲染失败: ${item.runtime.error}`)
      }
      return isEffectItemActiveAtFrame(item, currentFrame, {
        isTrackVisible: visible,
        selectedBoundary: false,
      })
    })
    const slotPlanOptions = {
      currentFrame,
      effectItems: activeEffectItems,
      isTrackVisible,
      getTimelineItem: ctx.getTimelineItem,
      selectedBoundaryItemId: ctx.selectedBoundaryItemId,
    }
    let slotPlan = planEffectSlots({
      ...slotPlanOptions,
      // 首次编译前，先把能匹配到片段的参数值当作候选；编译后再按真正的槽位声明接管。
      getSlotParamKeys: (item) =>
        item.runtime.slotParamKeys ??
        Object.keys(item.effectParams ?? {}).filter(
          (key) => typeof item.effectParams?.[key] === 'string',
        ),
    })

    // VisualFrame 由片段 runtime 持有。解码器可以在异步等待期间替换并关闭旧样本，
    // 因此普通轨道与槽位都在这里同步上传，后面的 pass 只读取本轮准备好的纹理。
    const uploadSource = (item: UnifiedTimelineItemData<MediaType>): void => {
      if (sourceTextureIds.has(item.id)) return
      const textureId = this.sourceUploader.ensureTextureForItem(item, visualFrames)
      if (textureId) sourceTextureIds.set(item.id, textureId)
    }
    for (const item of visibleItems) uploadSource(item)
    for (const itemId of slotPlan.takeoverItemIds) {
      // 槽位使用源画面，片段摆在主画布之外也仍可采样。
      const item = timelineItemsById.get(itemId)
      if (item) uploadSource(item)
    }

    const pending = activeEffectItems.filter((item) => !item.runtime.slotParamKeys)
    if (pending.length > 0) {
      await Promise.all(
        pending.map((item) =>
          this.effectRegistry.ensureInstance(item, undefined, signal).catch((error) => {
            signal?.throwIfAborted()
            if (this.options.failOnEffectError) throw error
          }),
        ),
      )
      signal?.throwIfAborted()
      if (generation !== this.effectGeneration) return false
      slotPlan = planEffectSlots({
        ...slotPlanOptions,
        getSlotParamKeys: (item) => item.runtime.slotParamKeys ?? [],
      })
    }

    // 被接管的片段这一帧完全只在效果 pass 里出现，主屏不再画它，因此不会重影。
    const renderQueue: VisualRenderQueueEntry[] = visibleItems
      .filter((item) => sourceTextureIds.has(item.id) && !slotPlan.takeoverItemIds.has(item.id))
      .map((item) => ({
        kind: 'media' as const,
        item,
        trackIndex: trackIndexMap.get(item.trackId) ?? -Infinity,
      }))

    for (const entry of slotPlan.entries) {
      renderQueue.push({
        kind: 'custom-effect',
        item: entry.effectItem,
        trackIndex: trackIndexMap.get(entry.effectItem.trackId) ?? -Infinity,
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
        this.chainAdapter.getChain(entry.item).render(ctx)
      } else {
        await this.getEffectPass(entry.item).render(ctx, entry.slotBindings, signal)
        signal?.throwIfAborted()
        if (generation !== this.effectGeneration) return false
      }
    }

    this.presentPass.render(ctx)

    // 只保留仍被某个效果项「声明为 texture 的参数」引用的源片段：槽位被清空或改绑后，
    // rotate pass 与 `item:<id>:rotated` 这张整幅 target 应该随之释放，而不是等片段被删除。
    this.slotBinder.retainSources(
      collectRetainedSlotSources(customEffectItems, (itemId) => timelineItemsById.has(itemId)),
    )
    return true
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

  /** 离屏任务开始前编译所有效果项，成功的实例由后续帧复用。 */
  async compileCustomEffects(
    items: readonly CustomEffectTimelineItemData[],
    signal: AbortSignal,
    snapshots: ReadonlyMap<string, CustomEffectPackage>,
  ): Promise<void> {
    const failures: CustomEffectCompilationFailure[] = []
    for (const item of items) {
      signal.throwIfAborted()
      try {
        await this.effectRegistry.ensureInstance(
          item,
          snapshots.get(item.effectDirectoryId),
          signal,
        )
      } catch (error) {
        failures.push({
          itemId: item.id,
          directoryId: item.effectDirectoryId,
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    signal.throwIfAborted()
    if (failures.length > 0) throw new CustomEffectCompilationError(failures)
  }

  /** 显式丢弃效果包缓存并重建该目录下的所有时间轴项。 */
  async recompileCustomEffectPackage(
    directoryId: string,
    customEffectItems: CustomEffectTimelineItemData[],
    trigger: 'manual' | 'offscreen' = 'manual',
    signal?: AbortSignal,
  ): Promise<CustomEffectCompileResult> {
    return this.effectRegistry.recompilePackage(directoryId, customEffectItems, trigger, signal)
  }

  clear(): void {
    const gl = this.runtime.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, this.options.canvas.width, this.options.canvas.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  disposeCustomEffectItem(itemId: string): void {
    this.effectGeneration++
    this.effectPasses.delete(itemId)
    this.effectRegistry.disposeItem(itemId)
  }

  resetCustomEffects(): void {
    this.effectGeneration++
    this.effectPasses.clear()
    this.effectRegistry.dispose()
  }

  dispose(): void {
    this.effectGeneration++
    this.effectPasses.clear()
    for (const resource of [
      this.chainAdapter,
      this.effectRegistry,
      this.slotBinder,
      this.sourceUploader,
      this.runtime,
    ]) {
      try {
        resource.dispose()
      } catch (error) {
        if (this.options.onCleanupError) this.options.onCleanupError(error)
        else console.error('释放时间轴渲染资源失败', error)
      }
    }
  }

  private getEffectPass(item: CustomEffectTimelineItemData): CustomEffectPass {
    const existing = this.effectPasses.get(item.id)
    if (existing) return existing
    const pass = new CustomEffectPass(item, this.effectRegistry, this.slotBinder)
    this.effectPasses.set(item.id, pass)
    return pass
  }
}

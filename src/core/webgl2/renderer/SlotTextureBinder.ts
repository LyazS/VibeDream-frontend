import type { MediaType, UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { VisualFrame } from '@/core/timelineitem/runtime/TimelineClipRuntime'
import type { CustomEffectSlotBindings, CustomEffectSlotState } from '@/core/custom-effects/types'
import type { BuildableTimelineItem } from '@/core/webgl2/chains/ItemPassBuilder'
import { ItemPassBuilder, getItemClockwiseRotation } from '@/core/webgl2/chains/ItemPassBuilder'
import type { RenderPassContext } from '@/core/webgl2/renderchain/RenderPassContext'
import type { WebGL2Runtime } from '@/core/webgl2/runtime/WebGL2Runtime'
import type { SourceTextureUploader } from '@/core/webgl2/renderer/SourceTextureUploader'
import { isSlotSourceItem, type EffectSlotBinding } from '@/core/webgl2/utils/EffectSlotPlan'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import type { RotateSourcePass } from '@/core/webgl2/passes/RotateSourcePass'

/** 未绑定的槽位采样到 1×1 透明黑，效果包不需要为每个空槽位建 render target。 */
const SLOT_FALLBACK_TEXTURE_ID = '__slot-fallback__'

export interface BoundSlotTexture {
  texture: WebGLTexture
  width: number
  height: number
}

export interface SlotTextureBinderDeps {
  runtime: WebGL2Runtime
  sourceUploader: Pick<SourceTextureUploader, 'ensureTextureForItem' | 'getTextureIdForItem'>
  getMediaItem: (mediaItemId: string) => UnifiedMediaItemData | undefined
  getTrack: (trackId: string) => { isVisible: boolean } | undefined
}

/** 单个槽位在当前帧的绑定结果。 */
export interface SlotResolveInput {
  bindings: readonly EffectSlotBinding[]
  ctx: RenderPassContext
  visualFrames: ReadonlyMap<string, VisualFrame>
}

/**
 * 把槽位里的时间轴片段 id 解析成可采样的纹理。
 *
 * 纹理取 `RotateSourcePass` 的输出（`item:<id>:rotated`），也就是「片段源画面 + 媒体朝向修正」；
 * 片段的位移/缩放/旋转/混合模式不参与槽位。
 *
 * pass 对象按片段缓存，执行结果只在**一次渲染内**按片段 id 再缓存一层：同一片段被同一效果的多个
 * 槽位引用、或被多个效果引用时，一次渲染里只做一次全屏 blit，后续绑定直接复用同一张纹理。
 *
 * 缓存作用域刻意限定在一次渲染内，而不是按帧号：预览循环在暂停时也会反复渲染同一个帧号，按帧号
 * 缓存会把「源视频帧还没解码出来」的临时失败、以及暂停期间的裁剪/替换编辑一起固化下来，槽位会
 * 一直停在透明黑或旧画面，直到播放头移动。
 */
export class SlotTextureBinder {
  private readonly itemPassBuilder: ItemPassBuilder
  private readonly rotateEntries = new Map<string, RotateSourcePassEntry>()
  private fallbackTexture: BoundSlotTexture | null = null
  /** 单次渲染内的解析结果，key = 源片段 id；`beginRender()` 开始新一轮渲染时丢弃。 */
  private renderCache: Map<string, BoundSlotTexture | null> | null = null

  constructor(private readonly deps: SlotTextureBinderDeps) {
    this.itemPassBuilder = new ItemPassBuilder({
      programs: deps.runtime.programs,
      targets: deps.runtime.targets,
      getMediaItem: deps.getMediaItem,
    })
  }

  /**
   * 开始一次新的渲染：丢弃上一次渲染的解析结果。
   *
   * 暂停时预览循环会反复渲染同一个帧号，所以缓存作用域必须是「一次渲染」而不是「一帧」，
   * 否则首轮的临时失败（源视频帧尚未解码）与暂停期间的编辑都会被固化。
   */
  beginRender(): void {
    this.renderCache = null
  }

  bindSlots(input: SlotResolveInput): CustomEffectSlotBindings {
    const hostTextures = new Map<string, BoundSlotTexture>()
    const states: Record<string, CustomEffectSlotState> = {}
    const resolvedInRender = this.ensureRenderCache()

    for (const binding of input.bindings) {
      const state: CustomEffectSlotState = {
        assigned: binding.sourceItemId !== null,
        active: false,
        width: 1,
        height: 1,
      }

      const resolved = binding.sourceItemId
        ? this.resolveSlotTextureOnce(binding.sourceItemId, input, resolvedInRender)
        : null
      if (resolved) {
        state.active = true
        state.width = resolved.width
        state.height = resolved.height
        hostTextures.set(binding.paramKey, resolved)
      } else {
        hostTextures.set(binding.paramKey, this.ensureFallbackTexture())
      }
      states[binding.paramKey] = state
    }

    return { hostTextures, states }
  }

  /** 释放单个源片段的 rotate pass 与 `item:<id>:rotated` target。 */
  disposeSource(itemId: string): void {
    const entry = this.rotateEntries.get(itemId)
    if (!entry) return
    entry.pass.dispose()
    this.rotateEntries.delete(itemId)
    // 目标已释放，本次渲染缓存里的纹理句柄随之失效。
    this.renderCache = null
  }

  /**
   * 只保留集合内的源片段缓存。
   *
   * 渲染器每帧传入「仍被某个效果项参数引用」的片段 id：片段被删除、或槽位被清空/改绑后，
   * 对应的 rotate pass 与 `item:<id>:rotated` target 在这里被回收。
   */
  retainSources(itemIds: ReadonlySet<string>): void {
    for (const itemId of [...this.rotateEntries.keys()]) {
      if (!itemIds.has(itemId)) {
        this.disposeSource(itemId)
      }
    }
  }

  dispose(): void {
    for (const itemId of [...this.rotateEntries.keys()]) {
      this.disposeSource(itemId)
    }
    this.fallbackTexture = null
    this.renderCache = null
    this.deps.runtime.textures.remove(SLOT_FALLBACK_TEXTURE_ID)
  }

  /** 同一次渲染内的解析结果；首次使用时惰性创建。 */
  private ensureRenderCache(): Map<string, BoundSlotTexture | null> {
    if (!this.renderCache) this.renderCache = new Map()
    return this.renderCache
  }

  /**
   * 同一次渲染内每个源片段只解析一次：rotate pass 的全屏 blit 是本链路最贵的操作，
   * 同一片段被多槽位/多效果引用时不应重复执行。
   */
  private resolveSlotTextureOnce(
    sourceItemId: string,
    input: SlotResolveInput,
    resolvedInRender: Map<string, BoundSlotTexture | null>,
  ): BoundSlotTexture | null {
    if (resolvedInRender.has(sourceItemId)) {
      return resolvedInRender.get(sourceItemId) ?? null
    }
    const resolved = this.resolveSlotTexture(sourceItemId, input)
    resolvedInRender.set(sourceItemId, resolved)
    return resolved
  }

  private resolveSlotTexture(
    sourceItemId: string,
    input: SlotResolveInput,
  ): BoundSlotTexture | null {
    const sourceItem = input.ctx.getTimelineItem(sourceItemId)
    if (!isSlotSourceItem(sourceItem)) return null

    const track = this.deps.getTrack(sourceItem.trackId)
    if (track && !track.isVisible) return null

    // 与可见性筛选保持一致：选中片段的结束帧仍算可渲染，沿用同一例外。
    const boundaryFrame = input.ctx.selectedBoundaryItemId === sourceItem.id
    if (!boundaryFrame && !isFrameInItemRange(sourceItem, input.ctx.frame)) return null

    const sourceTextureId = this.deps.sourceUploader.ensureTextureForItem(
      sourceItem,
      input.visualFrames,
    )
    if (!sourceTextureId) return null

    const rotate = this.ensureRotatePass(sourceItem)
    rotate.pass.render(input.ctx)
    // rotate 在源纹理缺失时会提前返回、不刷新输出 target。
    // 本链路在上面已确认 `ensureTextureForItem` 成功，因此这里只判断输出 target 是否已建立，
    // 取不到就按 fallback 处理。
    const rotated = input.ctx.textures.get(rotate.outputTextureId)
    if (!rotated) return null

    return { texture: rotated.texture, width: rotated.width, height: rotated.height }
  }

  private ensureRotatePass(item: BuildableTimelineItem): RotateSourcePassEntry {
    const rotation = getItemClockwiseRotation(item, this.deps.getMediaItem)
    const cached = this.rotateEntries.get(item.id)
    if (cached && cached.rotation === rotation) return cached

    // 媒体重新加载导致朝向变化时重建，避免继续用旧尺寸的输出 target。
    cached?.pass.dispose()
    const built = this.itemPassBuilder.buildRotatePass({
      prefix: `item:${item.id}`,
      item,
      getSourceTextureId: () => this.deps.sourceUploader.getTextureIdForItem(item.id),
      getRenderConfig: () => TimelineItemQueries.getResolvedRenderConfig(item),
    })
    const entry: RotateSourcePassEntry = {
      pass: built.pass,
      outputTextureId: built.outputTextureId,
      rotation,
    }
    this.rotateEntries.set(item.id, entry)
    return entry
  }

  /** `ensureTexture` 用 null 初始化，GL 会得到全 0（透明黑）的 1×1 纹理。 */
  private ensureFallbackTexture(): BoundSlotTexture {
    if (this.fallbackTexture) return this.fallbackTexture
    const resource = this.deps.runtime.textures.ensureTexture(SLOT_FALLBACK_TEXTURE_ID, 1, 1)
    this.fallbackTexture = { texture: resource.texture, width: 1, height: 1 }
    return this.fallbackTexture
  }
}

interface RotateSourcePassEntry {
  pass: RotateSourcePass
  outputTextureId: string
  rotation: number
}

function isFrameInItemRange(
  item: Pick<UnifiedTimelineItemData<MediaType>, 'timeRange'>,
  frame: number,
): boolean {
  return frame >= item.timeRange.timelineStartTime && frame < item.timeRange.timelineEndTime
}

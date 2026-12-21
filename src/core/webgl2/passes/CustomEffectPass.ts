import type { EffectSubjectTracks } from '@/core/custom-effects/types'
import type { RenderPassContext } from '@/core/webgl2/renderchain/RenderPassContext'
import type { CustomEffectRegistry } from '@/core/custom-effects/CustomEffectRegistry'
import type {
  CustomEffectSlotBindings,
  CustomEffectTimelineItemData,
} from '@/core/custom-effects/types'
import { computeCustomEffectTiming } from '@/core/custom-effects/timing'
import type { EffectSlotBinding } from '@/core/webgl2/utils/EffectSlotPlan'

/** 槽位纹理解析器：由渲染器提供，pass 不直接持有时间轴资源。 */
export interface CustomEffectSlotResolver {
  bindSlots(input: {
    bindings: readonly EffectSlotBinding[]
    ctx: RenderPassContext
  }): CustomEffectSlotBindings
}

/** 空槽位绑定。每次新建：`hostTextures` / `states` 会原样传给运行时，不共享可变实例。 */
function createEmptySlotBindings(): CustomEffectSlotBindings {
  return { hostTextures: new Map(), states: {} }
}

/**
 * 把当前主屏 read texture 作为 MAIN_INPUT、把槽位纹理作为同名 external texture，
 * 执行效果项自己的 Render Graph，并把结果写入主屏 ping-pong 的另一张纹理。
 *
 * 失败时 swapMainTarget 已把输入主屏复制到 write，因此其他轨道仍能看到原画面。
 * `lastFailureParams` 只用于同一组参数不重复尝试；渲染器已把 `timelineStatus === 'error'`
 * 的项排除出渲染队列，因此参数变化不会再触发这里重试，只有重新编译效果包才会恢复。
 */
export class CustomEffectPass {
  readonly id: string

  private lastFailureParams?: string

  constructor(
    private readonly item: CustomEffectTimelineItemData,
    private readonly registry: CustomEffectRegistry,
    private readonly slots: CustomEffectSlotResolver,
    private readonly resolveTracks?: (
      ctx: RenderPassContext,
      frame: number,
    ) => EffectSubjectTracks | undefined,
  ) {
    this.id = `custom-effect:${item.id}`
  }

  async render(
    ctx: RenderPassContext,
    slotBindings: readonly EffectSlotBinding[] = [],
  ): Promise<void> {
    ctx.targets.swapMainTarget()

    const params = this.item.effectParams ?? {}
    const paramsKey = JSON.stringify(params)
    if (this.item.timelineStatus === 'error' && paramsKey === this.lastFailureParams) {
      return
    }

    const input = ctx.targets.mainTarget.read
    const output = ctx.targets.mainTarget.write

    try {
      const slots =
        slotBindings.length > 0
          ? this.slots.bindSlots({ bindings: slotBindings, ctx })
          : createEmptySlotBindings()
      const timing = computeCustomEffectTiming(this.item.timeRange, ctx.frame, ctx.fps)
      const subjectTracks = this.resolveTracks?.(ctx, timing.timelineFrame)
      await this.registry.render(this.item, {
        inputTexture: input.texture,
        outputFramebuffer: output.framebuffer,
        width: ctx.canvasWidth,
        height: ctx.canvasHeight,
        timing,
        subjectTracks,
        // 包删除或改名后，旧的绑定对象也不能通过普通参数泄露到 JavaScript。
        params: Object.fromEntries(
          Object.entries(params).filter(
            ([key, value]) =>
              typeof value !== 'object' && !this.item.runtime.subjectTrackParamKeys?.includes(key),
          ),
        ),
        slots,
      })
      this.lastFailureParams = undefined
    } catch (error) {
      if (ctx.failOnEffectError) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`效果项 ${this.item.id} 渲染失败: ${message}`, { cause: error })
      }
      this.lastFailureParams = paramsKey
      ctx.targets.copyMainReadToWrite()
      console.error(`[custom-effect] 效果执行失败，已透传输入主屏: ${this.item.id}`, error)
    }
  }
}

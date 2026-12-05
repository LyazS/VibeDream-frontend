import type { RenderPass } from '@/core/webgl2/renderchain/RenderPass'
import type { RenderPassContext } from '@/core/webgl2/renderchain/RenderPassContext'
import type { CustomEffectRegistry } from '@/core/custom-effects/CustomEffectRegistry'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { computeCustomEffectProgress } from '@/core/custom-effects/progress'

/**
 * 把当前主屏 read texture 作为 MAIN_INPUT，执行效果项自己的 Render Graph，
 * 并把结果写入主屏 ping-pong 的另一张纹理。
 *
 * 失败时 swapMainTarget 已把输入主屏复制到 write，因此其他轨道仍能看到原画面。
 */
export class CustomEffectPass implements RenderPass {
  readonly id: string

  private lastFailureVersion?: string
  private lastFailureParams?: string

  constructor(
    private readonly item: CustomEffectTimelineItemData,
    private readonly registry: CustomEffectRegistry,
  ) {
    this.id = `custom-effect:${item.id}`
  }

  async render(ctx: RenderPassContext): Promise<void> {
    ctx.targets.swapMainTarget()

    const params = this.item.effectParams ?? {}
    const paramsKey = JSON.stringify(params)
    const failureVersion =
      this.item.timelineStatus === 'error'
        ? this.registry.getPackageVersion(this.item.effectDirectoryId)
        : undefined
    if (
      failureVersion !== undefined &&
      failureVersion === this.lastFailureVersion &&
      paramsKey === this.lastFailureParams
    ) {
      return
    }

    const input = ctx.targets.mainTarget.read
    const output = ctx.targets.mainTarget.write
    const renderFrame = Math.min(
      ctx.frame,
      Math.max(this.item.timeRange.timelineStartTime, this.item.timeRange.timelineEndTime - 1),
    )

    try {
      await this.registry.render(this.item, {
        inputTexture: input.texture,
        outputFramebuffer: output.framebuffer,
        width: ctx.canvasWidth,
        height: ctx.canvasHeight,
        progress: computeCustomEffectProgress(this.item, renderFrame),
        frame: Math.max(0, renderFrame - this.item.timeRange.timelineStartTime),
        fps: ctx.fps,
        params,
      })
      this.lastFailureVersion = undefined
      this.lastFailureParams = undefined
    } catch (error) {
      this.lastFailureVersion = this.registry.getPackageVersion(this.item.effectDirectoryId)
      this.lastFailureParams = paramsKey
      ctx.targets.copyMainReadToWrite()
      console.error(`[custom-effect] 效果执行失败，已透传输入主屏: ${this.item.id}`, error)
    }
  }

  dispose(): void {}
}

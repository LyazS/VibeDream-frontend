import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type {
  TimelineBaseRenderConfig,
  UnifiedTimelineItemData,
} from '@/core/timelineitem/model/timelineItem'
import { ItemLocalRasterPass } from '@/core/webgl2/passes/ItemLocalRasterPass'
import { RotateSourcePass } from '@/core/webgl2/passes/RotateSourcePass'
import type { RenderPass } from '@/core/webgl2/renderchain/RenderPass'
import type { ProgramManager } from '@/core/webgl2/runtime/ProgramManager'
import type { RenderTargetPool } from '@/core/webgl2/runtime/RenderTargetPool'

export type BuildableTimelineItem =
  | UnifiedTimelineItemData<'video'>
  | UnifiedTimelineItemData<'image'>

interface ItemPassBuilderParams {
  programs: Pick<ProgramManager, 'createProgram'>
  targets: Pick<RenderTargetPool, 'releaseRenderTarget' | 'ensureRenderTarget'>
  getMediaItem: (mediaItemId: string) => UnifiedMediaItemData | undefined
}

interface BuildItemPassesOptions<TItem extends BuildableTimelineItem> {
  prefix: string
  item: TItem
  getSourceTextureId: () => string | null
  getRenderConfig: () => TimelineBaseRenderConfig<TItem['mediaType']>
}

export interface ItemPassBuildResult {
  passes: RenderPass[]
  outputTextureId: string
}

export interface SinglePassBuildResult<TPass extends RenderPass> {
  pass: TPass
  outputTextureId: string
}

/** 媒体朝向修正所需的顺时针旋转角度，用于缓存 key 和 pass 重建判断。 */
export function getItemClockwiseRotation(
  item: BuildableTimelineItem,
  getMediaItem: (mediaItemId: string) => UnifiedMediaItemData | undefined,
): number {
  if (item.mediaType !== 'video') {
    return 0
  }
  return getMediaItem(item.mediaItemId)?.runtime.bunny?.bunnyMedia?.clockwiseRotation ?? 0
}

/**
 * 由 `RotateSourcePass → ItemLocalRasterPass → CompositeToMainPass` 组成的三段式
 * 片段链只在这里组装，纹理 id 命名固定为 `item:<id>:rotated` / `item:<id>:item-local`。
 *
 * 纹理槽位只需要朝向修正之后的画面，因此 rotate 与 item-local 两段可以分别获取：
 * 被效果片段接管的源片段只执行 rotate，不创建永远用不到的 item-local target。
 */
export class ItemPassBuilder {
  constructor(private readonly params: ItemPassBuilderParams) {}

  /** 只有媒体朝向修正这一段；槽位纹理就是它的输出。 */
  buildRotatePass<TItem extends BuildableTimelineItem>(
    options: BuildItemPassesOptions<TItem>,
  ): SinglePassBuildResult<RotateSourcePass> {
    const rotatedTextureId = `${options.prefix}:rotated`
    return {
      pass: new RotateSourcePass(
        `${options.prefix}:rotate`,
        this.params.programs,
        rotatedTextureId,
        this.params.targets,
        options.getSourceTextureId,
        getItemClockwiseRotation(options.item, this.params.getMediaItem),
      ),
      outputTextureId: rotatedTextureId,
    }
  }

  /** item 局部栅格化；被接管的片段不再执行这一段。 */
  buildItemLocalPass<TItem extends BuildableTimelineItem>(
    options: BuildItemPassesOptions<TItem>,
    rotatedTextureId: string,
  ): SinglePassBuildResult<ItemLocalRasterPass> {
    const itemLocalTextureId = `${options.prefix}:item-local`
    return {
      pass: new ItemLocalRasterPass(
        `${options.prefix}:item-local`,
        this.params.programs,
        itemLocalTextureId,
        this.params.targets,
        () => rotatedTextureId,
        () => {
          const config = options.getRenderConfig().visual
          return {
            width: config.width ?? 0,
            height: config.height ?? 0,
          }
        },
      ),
      outputTextureId: itemLocalTextureId,
    }
  }

  build<TItem extends BuildableTimelineItem>(
    options: BuildItemPassesOptions<TItem>,
  ): ItemPassBuildResult {
    const rotate = this.buildRotatePass(options)
    const local = this.buildItemLocalPass(options, rotate.outputTextureId)
    return { passes: [rotate.pass, local.pass], outputTextureId: local.outputTextureId }
  }
}

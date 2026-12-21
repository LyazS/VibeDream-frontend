import type { MediaType } from '@/core/mediaitem/types'
import type { SubjectMaskBinding } from '@/core/segmentation/binding'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { MainRenderTarget } from '@/core/webgl2/types'
import { WebGL2Runtime } from '@/core/webgl2/runtime/WebGL2Runtime'
import { TextureManager } from '@/core/webgl2/runtime/TextureManager'
import { RenderTargetPool } from '@/core/webgl2/runtime/RenderTargetPool'

/**
 * 单个 pass 执行时可见的运行时上下文。
 *
 * 设计原则：
 * - pass 只依赖渲染层，不依赖 `UnifiedMediaBunnyModule`
 * - 所有共享资源都通过 context 显式传入，便于测试和后续扩展
 * - pass 只消费渲染器为本轮上传的纹理；导出和截帧走同一套 renderer
 */
export interface RenderPassContext {
  /** 截帧和导出不允许缺少效果的帧进入编码器。 */
  failOnEffectError?: boolean
  gl: WebGL2RenderingContext
  runtime: WebGL2Runtime
  textures: TextureManager
  targets: RenderTargetPool
  frame: number
  fps: number
  canvasWidth: number
  /** 工程坐标尺寸，默认与输出一致。 */
  projectSize?: { width: number; height: number }
  canvasHeight: number
  mainTarget: MainRenderTarget
  maskBindings?: ReadonlyMap<string, SubjectMaskBinding>
  /** 本轮可用的源纹理 id，按时间轴项 id 索引。 */
  sourceTextureIds: ReadonlyMap<string, string>
  /** 当前帧的媒体片段查询，用于槽位解析。 */
  getTimelineItem: (itemId: string) => UnifiedTimelineItemData<MediaType> | undefined
  getTrack: (trackId: string) => { isVisible: boolean } | undefined
  /**
   * 选中片段的「结束帧例外」：播放头正好停在它的结束帧时，可见性筛选仍保留它，
   * 槽位解析必须沿用同一例外，否则接管后拿不到画面。
   */
  selectedBoundaryItemId: string | null
}

import type { MediaType } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { VisualFrame } from '@/core/timelineitem/runtime/TimelineClipRuntime'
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
 * - 时间轴上下文按帧快照传入（`visualFrames` / `getTimelineItem` / `getTrack`），
 *   pass 不自己持有会过期的快照；导出和截帧走同一套 renderer
 */
export interface RenderPassContext {
  gl: WebGL2RenderingContext
  runtime: WebGL2Runtime
  textures: TextureManager
  targets: RenderTargetPool
  frame: number
  fps: number
  canvasWidth: number
  canvasHeight: number
  mainTarget: MainRenderTarget
  /** 当前帧可用的视觉帧，按时间轴项 id 索引。 */
  visualFrames: ReadonlyMap<string, VisualFrame>
  /** 当前帧的时间轴项查询（含效果项），用于槽位等需要时间轴上下文的 pass。 */
  getTimelineItem: (itemId: string) => UnifiedTimelineItemData<MediaType> | undefined
  getTrack: (trackId: string) => { isVisible: boolean } | undefined
  /**
   * 选中片段的「结束帧例外」：播放头正好停在它的结束帧时，可见性筛选仍保留它，
   * 槽位解析必须沿用同一例外，否则接管后拿不到画面。
   */
  selectedBoundaryItemId: string | null
}

import { cloneDeep } from 'lodash'
import { abortable } from './abortable'
import { AssetFileError } from '@/core/asset/files/errors'
import { setupTimelineItemBunny } from '@/core/bunnyUtils/timelineItemSetup'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import type { MediaType, UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { includesTimelineFrame } from '@/core/types/timeRange'
import { TimelineItemFactory } from '@/core/timelineitem/runtime/factory'
import type {
  TimelineClipRuntime,
  VisualFrame,
} from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { WebGLExportRenderer } from '@/core/utils/WebGLExportRenderer'
import type {
  CustomEffectTimelineItemData,
  RecompilePreviewPackage,
} from '@/core/custom-effects/types'
import { cloneCustomEffectTimelineItem } from '@/core/custom-effects/timelineItem'
import { isCustomEffectItemVisibleAtFrame } from '@/core/custom-effects/timing'

export interface TimelineFrameCaptureOptions {
  videoWidth: number
  /** 工程坐标尺寸，默认与输出一致。 */
  projectSize?: { width: number; height: number }
  videoHeight: number
  timelineItems: UnifiedTimelineItemData<MediaType>[]
  customEffectItems?: CustomEffectTimelineItemData[]
  recompilePreviewPackage?: RecompilePreviewPackage
  /**
   * 本次会话计划渲染的帧（会话帧率单位）。提供后只预编译这些帧命中、
   * 且所属轨道可见的效果项；未提供时保守预编译全部效果项。
   */
  frameNumbers?: number[]
  projectId?: string
  tracks: { id: string; isVisible: boolean; isMuted: boolean }[]
  getMediaItem: (id: string) => UnifiedMediaItemData | undefined
  signal?: AbortSignal
  onCleanupError?: (error: unknown) => void
  /** 快照缺少解码资源时补齐运行时资源，不重新读取可编辑元数据。 */
  prepareMedia?: (id: string, signal: AbortSignal) => Promise<unknown>
  timeoutMs?: number
  frameRate?: number
}

export interface CaptureTimelineFrameOptions {
  mimeType?: string
  quality?: number
  signal?: AbortSignal
  onCleanupError?: (error: unknown) => void
  /** 本次要渲染的帧；用于把效果包预编译限制在命中范围内。 */
  frameNumbers?: number[]
  timeoutMs?: number
}

function requireMedia(media: UnifiedMediaItemData | undefined) {
  if (!media || media.mediaStatus === 'missing')
    throw new AssetFileError('not_ready', '请先恢复原始媒体文件。')
  return media
}

/** 在固定工程快照上离屏渲染多帧，独立管理截帧资源，不改变编辑器播放状态。 */
export class TimelineFrameCaptureSession {
  private canvas: HTMLCanvasElement | null = null
  private webglRenderer: WebGLExportRenderer | null = null
  private customEffectItems: CustomEffectTimelineItemData[] = []
  /** 当前截帧会话独占的 runtime，连续截帧期间复用这些缓存。 */
  private readonly clipRuntimes = new Map<string, TimelineClipRuntime>()
  private readonly frameRate: number
  private initialized = false
  private readonly compiled = new Set<string>()
  /** 以渲染器帧率记录已计划的帧。范围未知时准备完整会话。 */
  private scopeFrames?: Set<number>
  private disposed = false
  private readonly config: TimelineFrameCaptureOptions
  private readonly signal: AbortSignal
  private readonly media = new Map<string, UnifiedMediaItemData>()
  private readonly tracksById = new Map<string, TimelineFrameCaptureOptions['tracks'][number]>()

  constructor(config: TimelineFrameCaptureOptions) {
    // 首次异步等待前复制全部可编辑数据；素材解码器和位图仅借用，仍由素材库持有。
    const items = config.timelineItems.map((item) => TimelineItemFactory.clone(item))
    for (const { mediaItemId: id } of items) {
      if (!id || this.media.has(id)) continue
      const original = config.getMediaItem(id)
      if (!original) continue
      this.media.set(id, {
        ...cloneDeep({ ...original, runtime: {} }),
        runtime: { bunny: { ...original.runtime?.bunny } },
      })
    }
    this.customEffectItems = (config.customEffectItems ?? []).map(cloneCustomEffectTimelineItem)
    this.config = {
      ...config,
      timelineItems: items,
      tracks: cloneDeep(config.tracks),
    }
    for (const track of this.config.tracks) {
      if (!this.tracksById.has(track.id)) this.tracksById.set(track.id, track)
    }
    this.signal = AbortSignal.any([
      ...(config.signal ? [config.signal] : []),
      AbortSignal.timeout(config.timeoutMs ?? 60_000),
    ])
    this.frameRate = config.frameRate ?? RENDERER_FPS
    if (config.frameNumbers) this.noteScopeFrames(config.frameNumbers)
  }

  private check() {
    this.signal.throwIfAborted()
    if (this.disposed) throw new DOMException('截帧会话已释放', 'AbortError')
  }

  private isTrackVisible(trackId: string): boolean {
    return this.tracksById.get(trackId)?.isVisible !== false
  }

  private noteScopeFrames(frames: readonly number[]) {
    if (this.initialized) return
    this.scopeFrames ??= new Set()
    for (const frame of frames) this.scopeFrames.add(this.toRendererFrame(frame))
  }

  /** 会话帧率换算为渲染器帧率（30fps）。 */
  private toRendererFrame(frameNumber: number): number {
    return Math.round(frameNumber * (RENDERER_FPS / this.frameRate))
  }

  async initialize(): Promise<void> {
    this.check()
    if (this.initialized) {
      return
    }

    try {
      const renderer = this.createCanvas(this.config.videoWidth, this.config.videoHeight)
      await this.prepareFrames(renderer, this.scopeFrames && [...this.scopeFrames])
      this.check()
      this.initialized = true
    } catch (error) {
      await this.dispose()
      throw error
    }
  }

  private async prepareFrames(renderer: WebGLExportRenderer, frames?: readonly number[]) {
    const uncompiled = this.customEffectItems.filter(
      (item) =>
        !this.compiled.has(item.id) &&
        this.isTrackVisible(item.trackId) &&
        (!frames || frames.some((frame) => isCustomEffectItemVisibleAtFrame(item, frame))),
    )
    if (!this.initialized || uncompiled.length) {
      await renderer.compileCustomEffects(
        uncompiled,
        this.signal,
        this.config.recompilePreviewPackage,
      )
      this.check()
      for (const item of uncompiled) this.compiled.add(item.id)
    }
    await this.prepareClips(frames)
  }

  async captureFrame(
    frameNumber: number,
    options: CaptureTimelineFrameOptions = {},
  ): Promise<Blob> {
    this.noteScopeFrames(options.frameNumbers ?? [frameNumber])
    await this.renderToCanvas(frameNumber)
    return await abortable(canvasToBlob(this.getCanvas(), options), this.signal)
  }

  /** 返回复用的离屏画布；调用者须在渲染下一帧前完成编码或复制。 */
  async renderToCanvas(frameNumber: number): Promise<HTMLCanvasElement> {
    this.check()
    if (!Number.isInteger(frameNumber) || frameNumber < 0) throw new Error('无效截图帧数')
    await this.initialize()
    // 复用会话时可能跳到初始范围之外，此时只补齐新帧需要的资源。
    const frame = this.toRendererFrame(frameNumber)
    if (this.scopeFrames && !this.scopeFrames.has(frame)) {
      await this.prepareFrames(this.webglRenderer!, [frame])
      this.scopeFrames.add(frame)
    }
    await this.renderFrame(frame)
    return this.getCanvas()
  }

  async captureFrames(
    frameNumbers: number[],
    options: CaptureTimelineFrameOptions = {},
  ): Promise<Blob[]> {
    this.noteScopeFrames(options.frameNumbers ?? frameNumbers)
    await this.initialize()

    const results: Blob[] = []
    for (const frameNumber of frameNumbers) {
      await this.renderToCanvas(frameNumber)
      results.push(await abortable(canvasToBlob(this.getCanvas(), options), this.signal))
    }
    return results
  }

  getCanvas(): HTMLCanvasElement {
    if (!this.canvas) {
      throw new Error('离屏画布尚未初始化')
    }
    return this.canvas
  }

  async dispose(): Promise<void> {
    this.disposed = true

    const runtimes = [...this.clipRuntimes.values()]
    this.clipRuntimes.clear()
    this.scopeFrames?.clear()
    this.compiled.clear()
    this.customEffectItems = []
    this.media.clear()

    const renderer = this.webglRenderer
    const canvas = this.canvas
    this.webglRenderer = null
    this.canvas = null
    this.initialized = false

    // 任一资源同步抛错或异步拒绝，都不能阻止其余资源释放或覆盖原始执行错误。
    const cleanup = [
      () => renderer?.dispose(),
      () => {
        if (canvas) canvas.width = canvas.height = 0
      },
      ...runtimes.map((runtime) => () => runtime.dispose()),
    ]
    const results = await Promise.allSettled(cleanup.map(async (release) => release()))
    for (const result of results) {
      if (result.status !== 'rejected') continue
      if (this.config.onCleanupError) this.config.onCleanupError(result.reason)
      else console.warn('释放截帧资源失败', result.reason)
    }
  }

  private createCanvas(width: number, height: number): WebGLExportRenderer {
    this.webglRenderer = new WebGLExportRenderer({
      width,
      height,
      projectSize: this.config.projectSize,
      onCleanupError: this.config.onCleanupError,
      getTrack: (trackId: string) => {
        const track = this.tracksById.get(trackId)
        return track
          ? {
              isVisible: track.isVisible,
            }
          : undefined
      },
      getMediaItem: (id) => this.media.get(id),
      trackIndexMap: () => new Map(this.config.tracks.map((track, index) => [track.id, index])),
    })
    this.canvas = this.webglRenderer.canvas
    return this.webglRenderer
  }

  private async prepareClips(frames?: readonly number[]) {
    // 保留所有片段的元数据以解析槽位绑定。只为命中帧的可见轨道解码，包括画布外的纹理源。
    for (const clonedItem of this.config.timelineItems) {
      this.check()
      if (
        this.clipRuntimes.has(clonedItem.id) ||
        clonedItem.mediaType === 'audio' ||
        !this.isTrackVisible(clonedItem.trackId) ||
        (frames && !frames.some((frame) => includesTimelineFrame(clonedItem.timeRange, frame)))
      )
        continue

      const id = clonedItem.mediaItemId
      const snapshot = requireMedia(this.media.get(id))

      const key = clonedItem.mediaType === 'image' ? 'imageClip' : 'bunnyMedia'
      // 准备完成后按素材 ID 借用最新解码资源，保留截帧开始时的可编辑属性。
      if (!snapshot.runtime.bunny?.[key] && this.config.prepareMedia) {
        await abortable(this.config.prepareMedia(id, this.signal), this.signal)
        this.check()
        const ready = requireMedia(this.config.getMediaItem(id))
        if (!ready.runtime.bunny?.[key]) throw new AssetFileError('not_ready', '媒体尚未就绪')
        snapshot.runtime.bunny = { ...ready.runtime.bunny }
      }
      await setupTimelineItemBunny(clonedItem, snapshot, this.signal)
      // 先接管新资源，再检查异步返回期间的取消，确保 initialize 失败时统一释放。
      const runtime = clonedItem.runtime.clipRuntime
      if (runtime) {
        this.clipRuntimes.set(clonedItem.id, runtime)
      }
      this.check()
    }
  }

  private async renderFrame(frameIn30fps: number): Promise<void> {
    const visualFrames = new Map<string, VisualFrame>()

    this.check()
    const visible = this.config.timelineItems.filter(
      (item) =>
        item.mediaType !== 'audio' &&
        this.isTrackVisible(item.trackId) &&
        includesTimelineFrame(item.timeRange, frameIn30fps),
    )
    const rendered = await Promise.allSettled(
      visible.map(async (item) => {
        this.check()
        const runtime = item.runtime.clipRuntime
        if (!runtime?.capabilities.visual) {
          throw new Error(`frame_unavailable：视觉运行时不可用 ${item.id}`)
        }

        const visualFrame = await abortable(
          runtime.waitVisualFrame(frameIn30fps, { signal: this.signal }),
          this.signal,
          (late) => late?.videoSample?.close(),
        )
        this.check()
        if (!visualFrame || visualFrame.imageBitmap?.width === 0) {
          throw new Error(`frame_unavailable：必要视觉帧不可用 ${item.id}`)
        }

        visualFrames.set(item.id, visualFrame)
      }),
    )

    const failed = rendered.find((result) => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
    this.check()
    if (!this.webglRenderer) {
      throw new Error('离屏渲染器未初始化')
    }

    await this.webglRenderer.render(
      this.config.timelineItems,
      frameIn30fps,
      visualFrames,
      this.customEffectItems,
      this.signal,
    )
    this.check()
    // 只确认本帧借用的素材仍存在且原文件未失效，重建解码器不会改变快照。
    for (const item of visible) requireMedia(this.config.getMediaItem(item.mediaItemId))
  }
}

export async function captureTimelineFrames(
  config: TimelineFrameCaptureOptions,
  frameNumbers: number[],
  options: CaptureTimelineFrameOptions = {},
): Promise<Blob[]> {
  const session = new TimelineFrameCaptureSession({
    ...config,
    signal: options.signal ?? config.signal,
    onCleanupError: options.onCleanupError ?? config.onCleanupError,
    timeoutMs: options.timeoutMs ?? config.timeoutMs,
    frameNumbers: options.frameNumbers ?? config.frameNumbers,
  })
  try {
    return await session.captureFrames(frameNumbers, options)
  } finally {
    await session.dispose()
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')

  try {
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
  } finally {
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }
}

async function canvasToBlob(
  canvas: HTMLCanvasElement,
  options: CaptureTimelineFrameOptions,
): Promise<Blob> {
  const mimeType = options.mimeType ?? 'image/png'
  const quality = options.quality ?? 1.0

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob)
          return
        }
        reject(new Error('Canvas 转换为 Blob 失败'))
      },
      mimeType,
      quality,
    )
  })
}

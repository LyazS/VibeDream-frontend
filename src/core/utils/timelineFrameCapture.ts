import { trackingCache } from '@/core/tracking/trackCache'
import { prepareEffectSubjectTracks } from '@/core/custom-effects/subjectTracks'
import { cloneDeep } from 'lodash'
import { abortable } from './abortable'
import { setupTimelineItemBunny } from '@/core/bunnyUtils/timelineItemSetup'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import type { MediaType, UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import { TimelineItemFactory } from '@/core/timelineitem/runtime/factory'
import type {
  TimelineClipRuntime,
  VisualFrame,
} from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { orderedMotionClips, prepareMotionFollow } from '@/core/tracking/motionFollow'
import { applyAnimationToConfig } from '@/core/utils/animationInterpolation'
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
  /** 快照缺少解码资源时补齐运行时资源，不重新读取可编辑元数据。 */
  prepareMedia?: (id: string) => Promise<unknown>
  timeoutMs?: number
  frameRate?: number
}

export interface CaptureTimelineFrameOptions {
  mimeType?: string
  quality?: number
  signal?: AbortSignal
  /** 本次要渲染的帧；用于把效果包预编译限制在命中范围内。 */
  frameNumbers?: number[]
  prepareMedia?: (id: string) => Promise<unknown>
  timeoutMs?: number
}

/** 在固定工程快照上离屏渲染多帧，独立管理截帧资源，不改变编辑器播放状态。 */
export class TimelineFrameCaptureSession {
  private canvas: HTMLCanvasElement | null = null
  private webglRenderer: WebGLExportRenderer | null = null
  private applyMotion?: (frame: number) => void
  private clonedTimelineItems: UnifiedTimelineItemData<MediaType>[] = []
  private customEffectItems: CustomEffectTimelineItemData[] = []
  /** 当前截帧会话独占的 runtime，连续截帧期间复用这些缓存。 */
  private readonly clipRuntimes = new Map<string, TimelineClipRuntime>()
  private frameRate: number
  private initialized = false
  private readonly compiled = new Set<string>()
  private readonly effectSources = new Set<string>()
  /** 已知要渲染的帧；null 表示未知，此时保守预编译全部效果项。 */
  private scopeFrames: number[] | null
  private disposed = false
  private readonly config: TimelineFrameCaptureOptions
  private readonly signal: AbortSignal
  private readonly mediaSources = new Map<string, UnifiedMediaItemData>()
  private readonly tracksById = new Map<string, TimelineFrameCaptureOptions['tracks'][number]>()

  constructor(config: TimelineFrameCaptureOptions) {
    // 首次异步等待前复制全部可编辑数据；素材解码器和位图仅借用，仍由素材库持有。
    const items = config.timelineItems.map((item) => TimelineItemFactory.clone(item))
    const media = new Map<string, UnifiedMediaItemData>()
    const snapshotMedia = (id: string, original: UnifiedMediaItemData): UnifiedMediaItemData => {
      let captured = media.get(id)
      if (!captured) {
        captured = {
          ...cloneDeep({ ...original, runtime: {} }),
          runtime: {
            bunny: { ...original.runtime?.bunny },
            trackingCache: original.metadata?.subjectTracks?.length
              ? trackingCache(original)
              : undefined,
          },
        }
        this.mediaSources.set(id, original)
        media.set(id, captured)
      }
      return captured
    }
    for (const item of items) {
      if (!item.mediaItemId || media.has(item.mediaItemId)) continue
      const original = config.getMediaItem(item.mediaItemId)
      if (original) snapshotMedia(item.mediaItemId, original)
    }
    this.customEffectItems = (config.customEffectItems ?? []).map(cloneCustomEffectTimelineItem)
    this.config = {
      ...config,
      timelineItems: items,
      tracks: cloneDeep(config.tracks),
      getMediaItem: (id) => media.get(id),
    }
    for (const track of this.config.tracks) {
      if (!this.tracksById.has(track.id)) this.tracksById.set(track.id, track)
    }
    this.signal = AbortSignal.any([
      ...(config.signal ? [config.signal] : []),
      AbortSignal.timeout(config.timeoutMs ?? 60_000),
    ])
    this.frameRate = config.frameRate ?? RENDERER_FPS
    this.scopeFrames = config.frameNumbers ? [...config.frameNumbers] : null
  }

  private check() {
    this.signal.throwIfAborted()
    if (this.disposed) throw new DOMException('截帧会话已释放', 'AbortError')
  }

  private isTrackVisible(trackId: string): boolean {
    return this.tracksById.get(trackId)?.isVisible !== false
  }

  /** 收窄效果包预编译范围：只会并入后续帧，不会因为某次调用缩减已知范围。 */
  private noteScopeFrames(frames: readonly number[]) {
    if (!frames.length) return
    const merged = new Set(this.scopeFrames ?? [])
    for (const frame of frames) merged.add(frame)
    this.scopeFrames = [...merged]
  }

  /**
   * 需要预编译的效果项：所属轨道可见，且命中本次要渲染的某个帧。
   * 帧范围未知时返回全部，保持「先编译再截帧」的保守行为。
   */
  private effectItemsToCompile(): CustomEffectTimelineItemData[] {
    const frames = this.scopeFrames
    if (!frames) return this.customEffectItems.filter((item) => this.isTrackVisible(item.trackId))
    const rendererFrames = frames.map((frame) => this.toRendererFrame(frame))
    return this.customEffectItems.filter(
      (item) =>
        this.isTrackVisible(item.trackId) &&
        rendererFrames.some((frame) => isCustomEffectItemVisibleAtFrame(item, frame)),
    )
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
      await this.prepareEffects(renderer, this.effectItemsToCompile())
      this.initialized = true
    } catch (error) {
      await this.dispose()
      throw error
    }
  }

  private async prepareEffects(
    renderer: WebGLExportRenderer,
    effects: CustomEffectTimelineItemData[],
  ) {
    const uncompiled = effects.filter((item) => !this.compiled.has(item.id))
    if (!this.initialized || uncompiled.length) {
      await renderer.compileCustomEffects(
        uncompiled,
        this.signal,
        this.config.recompilePreviewPackage,
      )
      this.check()
      for (const item of uncompiled) this.compiled.add(item.id)
    }
    // 未提供帧范围的会话仍预编译所有包，轨迹依赖则等实际命中再校验。
    const requested = !this.initialized && !this.scopeFrames ? [] : effects
    const sources = await abortable(
      prepareEffectSubjectTracks(
        requested,
        this.config.timelineItems,
        this.config.getMediaItem,
        (media) => this.prepareResource(media),
        this.signal,
      ),
      this.signal,
    )
    this.check()
    for (const id of sources) this.effectSources.add(id)
    const motionClips = orderedMotionClips(
      this.config.timelineItems,
      (item) => this.isTrackVisible(item.trackId) || this.effectSources.has(item.id),
    )
    if (!this.initialized) {
      this.clonedTimelineItems = await this.cloneAndRebuildTimelineItems(
        this.config.timelineItems,
        this.config.getMediaItem,
        motionClips,
      )
    }
    this.check()
    this.applyMotion = await abortable(
      prepareMotionFollow(motionClips, this.config.getMediaItem),
      this.signal,
    )
    this.check()
  }

  private async prepareResource(media: UnifiedMediaItemData) {
    if (!this.config.prepareMedia) return
    await abortable(this.config.prepareMedia(media.id), this.signal)
    this.check()
    // 只补齐解码资源，保留会话创建时的元数据。
    media.runtime.bunny = { ...this.mediaSources.get(media.id)?.runtime.bunny }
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
    // 复用会话时可能跳到首次预编译范围之外，先校验新命中的效果。
    const frame = this.toRendererFrame(frameNumber)
    const pending = this.customEffectItems.filter(
      (item) =>
        (!this.compiled.has(item.id) ||
          (item.runtime.subjectTrackParamKeys?.length && !item.runtime.pinnedSubjectTracks)) &&
        this.isTrackVisible(item.trackId) &&
        isCustomEffectItemVisibleAtFrame(item, frame),
    )
    if (pending.length) await this.prepareEffects(this.webglRenderer!, pending)
    await this.renderFrame(frameNumber)
    this.check()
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
    this.applyMotion = undefined
    this.customEffectItems = []
    this.mediaSources.clear()
    this.clonedTimelineItems = []

    this.webglRenderer?.dispose()
    this.webglRenderer = null
    if (this.canvas) this.canvas.width = this.canvas.height = 0
    this.canvas = null
    this.initialized = false

    await abortable(
      Promise.allSettled(runtimes.map((runtime) => runtime.dispose())),
      this.signal,
    ).catch(() => {})
  }

  private createCanvas(width: number, height: number): WebGLExportRenderer {
    this.webglRenderer = new WebGLExportRenderer({
      width,
      height,
      projectSize: this.config.projectSize,
      getTrack: (trackId: string) => {
        const track = this.tracksById.get(trackId)
        return track
          ? {
              isVisible: track.isVisible,
            }
          : undefined
      },
      getMediaItem: this.config.getMediaItem,
      trackIndexMap: () => new Map(this.config.tracks.map((track, index) => [track.id, index])),
    })
    this.canvas = this.webglRenderer.canvas
    return this.webglRenderer
  }

  private async cloneAndRebuildTimelineItems(
    originalItems: UnifiedTimelineItemData<MediaType>[],
    getMediaItem: (id: string) => UnifiedMediaItemData | undefined,
    motionClips: ReadonlyMap<string, UnifiedTimelineItemData>,
  ): Promise<UnifiedTimelineItemData<MediaType>[]> {
    this.clonedTimelineItems = []
    this.clipRuntimes.clear()

    // A hidden clip can still provide upright dimensions to a visible follower.
    for (const originalItem of originalItems) {
      this.check()
      const clonedItem = originalItem
      this.clonedTimelineItems.push(clonedItem)
      const visible = this.isTrackVisible(clonedItem.trackId)
      if (clonedItem.mediaType === 'audio' || (!visible && !motionClips.has(clonedItem.id)))
        continue

      const mediaItem = getMediaItem(clonedItem.mediaItemId)
      if (!mediaItem) {
        throw new Error(`找不到媒体项目: ${clonedItem.mediaItemId}`)
      }

      const hasResource =
        clonedItem.mediaType === 'image'
          ? mediaItem.runtime.bunny?.imageClip
          : mediaItem.runtime.bunny?.bunnyMedia
      if (!hasResource) await this.prepareResource(mediaItem)

      if (!visible) continue
      await abortable(setupTimelineItemBunny(clonedItem, mediaItem), this.signal, () => {
        void clonedItem.runtime.clipRuntime?.dispose()
      })
      this.check()

      const runtime = clonedItem.runtime.clipRuntime
      if (runtime) {
        this.clipRuntimes.set(clonedItem.id, runtime)
      }
    }

    return this.clonedTimelineItems
  }
  private async renderFrame(frameNumber: number): Promise<void> {
    const frameIn30fps = this.toRendererFrame(frameNumber)
    const visualFrames = new Map<string, VisualFrame>()

    this.check()
    const rendered = await Promise.allSettled(
      this.clonedTimelineItems.map(async (item) => {
        this.check()
        applyAnimationToConfig(item, frameIn30fps)
        if (
          !this.isTrackVisible(item.trackId) ||
          (!TimelineItemQueries.isVideoTimelineItem(item) &&
            !TimelineItemQueries.isImageTimelineItem(item))
        ) {
          return
        }

        if (
          frameIn30fps < item.timeRange.timelineStartTime ||
          frameIn30fps >= item.timeRange.timelineEndTime
        ) {
          return
        }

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
        if (!visualFrame) {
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

    this.applyMotion?.(frameIn30fps)
    await this.webglRenderer.render(
      this.clonedTimelineItems,
      frameIn30fps,
      visualFrames,
      this.customEffectItems,
    )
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
    timeoutMs: options.timeoutMs ?? config.timeoutMs,
    prepareMedia: options.prepareMedia ?? config.prepareMedia,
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

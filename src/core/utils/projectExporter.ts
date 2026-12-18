import { trackingCache } from '@/core/tracking/trackCache'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
/**
 * 项目导出工具
 * 提供视频项目导出为 MP4 文件的功能
 * 以及单个素材导出功能
 */

import {
  Output,
  Mp4OutputFormat,
  Mp3OutputFormat,
  BufferTarget,
  CanvasSource,
  AudioSampleSource,
  type Quality,
  type WrappedAudioBuffer,
} from 'mediabunny'

/**
 * 带音量信息的音频缓冲
 */
export interface AudioBufferWithVolume {
  /** 音频缓冲数组 */
  buffers: WrappedAudioBuffer[]
  /** 对应的音量值 (0-1) */
  volume: number
}
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { MediaType } from '@/core/mediaitem'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import { TimelineItemFactory } from '@/core/timelineitem/runtime/factory'
import type {
  TimelineClipRuntime,
  VisualFrame,
} from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import { AudioSegmentRenderer } from '@/core/mediabunny/audio-segment-renderer'
import { RENDERER_FPS, AUDIO_DEFAULT_SAMPLE_RATE } from '@/core/mediabunny/constant'
import { orderedMotionClips, prepareMotionFollow } from '@/core/tracking/motionFollow'
import { abortable } from './abortable'
import { applyAnimationToConfig } from '@/core/utils/animationInterpolation'
import { calculateExportTotalFrames } from '@/core/utils/exportDuration'
import { setupTimelineItemBunny } from '@/core/bunnyUtils/timelineItemSetup'
import { WebGLExportRenderer } from '@/core/utils/WebGLExportRenderer'

import { assetPersistenceService } from '@/core/asset/persistence'
import {
  decodeVerifiedMedia,
  disposeVerifiedMedia,
  getVerifiedMediaFile,
} from '@/core/datasource/providers/linked-file/VerifiedMediaSnapshot'
import {
  createLinkedMediaReader,
  toLinkedMediaError,
} from '@/core/datasource/providers/linked-file/LinkedMediaReader'

import type { LinkedMediaIssue } from '@/core/datasource/providers/linked-file/LinkedFileSource'
import type {
  CustomEffectTimelineItemData,
  RecompilePreviewPackage,
} from '@/core/custom-effects/types'
import { prepareEffectSubjectTracks } from '@/core/custom-effects/subjectTracks'
import { cloneCustomEffectTimelineItem } from '@/core/custom-effects/timelineItem'

export const VERIFYING_LINKED_MEDIA_STAGE = 'verifying-linked-media'

export class LinkedMediaExportError extends Error {
  constructor(readonly issues: { name: string; issue: LinkedMediaIssue }[]) {
    super(
      `Unable to export linked media: ${issues.map(({ name, issue }) => `${name} (${issue})`).join(', ')}`,
    )
    this.name = 'LinkedMediaExportError'
  }
}

/**
 * 导出类型
 */
export type ExportType = 'video' | 'audio'

/**
 * 导出项目参数接口
 */
export interface ExportProjectOptions {
  /** 导出类型（视频或仅音频） */
  exportType: ExportType
  /** 视频分辨率宽度 */
  videoWidth: number
  /** 视频分辨率高度 */
  videoHeight: number
  /** 工程坐标尺寸，默认与输出一致。 */
  projectSize?: { width: number; height: number }
  /** 项目名称 */
  projectName: string
  /** 时间轴项目列表 */
  timelineItems: UnifiedTimelineItemData<MediaType>[]
  /** 自定义效果项 */
  customEffectItems?: CustomEffectTimelineItemData[]
  recompilePreviewPackage?: RecompilePreviewPackage
  /** 工程 ID，效果运行时据此定位效果包 */
  projectId?: string
  /** 轨道列表 */
  tracks: { id: string; isVisible: boolean; isMuted: boolean }[]
  /** 仅在缺少跟踪视频解码器时补齐资源。 */
  prepareMedia?: (id: string) => Promise<unknown>
  /** 获取媒体项目的函数 */
  getMediaItem: (id: string) => UnifiedMediaItemData | undefined
  /** 获取素材资产的函数 */
  /** 进度更新回调函数（可选） */
  onProgress?: (stage: string, progress: number, details?: string) => void
  /** 视频质量 */
  videoQuality: Quality
  /** 音频质量 */
  audioQuality: Quality
  /** 导出帧率（可选，默认 30fps） */
  frameRate?: number
}

export {
  exportMediaItem,
  exportTimelineItem,
  type ExportMediaItemOptions,
  type ExportTimelineItemOptions,
} from './mediaExporter'

/**
 * 导出取消错误类
 * 用于区分取消操作和其他错误
 */
export class ExportCancelledError extends Error {
  constructor() {
    super('导出已取消')
    this.name = 'ExportCancelledError'
  }
}

/**
 * 导出管理器类
 * 封装所有导出逻辑
 */
export class ExportManager {
  // Canvas 相关
  private canvas: HTMLCanvasElement | null = null
  private webglRenderer: WebGLExportRenderer | null = null

  // MediaBunny 组件
  private output: Output | null = null
  private canvasSource: CanvasSource | null = null
  private audioSource: AudioSampleSource | null = null

  // 音频渲染器
  private audioSegmentRenderer: AudioSegmentRenderer | null = null

  // 克隆的时间轴项目
  private applyMotion?: (frame: number) => void
  private clonedTimelineItems: UnifiedTimelineItemData<MediaType>[] = []

  // 导出会话独立的效果项，避免覆盖预览实例的运行状态。
  private readonly customEffectItems: CustomEffectTimelineItemData[]

  // 导出会话专用的片段 runtime
  private clipRuntimes: Map<string, TimelineClipRuntime> = new Map()

  // 导出配置
  private config: ExportProjectOptions

  // 帧率配置
  private frameRate: number

  // 控制标志
  private isExporting: boolean = false
  private shouldCancel: boolean = false
  private readonly linkedSnapshots = new Map<string, UnifiedMediaItemData>()
  private readonly maskSnapshots = new Map<
    string,
    import('@/core/segmentation/mask').SubjectMask[]
  >()
  private readonly trackingMedia = new Map<string, UnifiedMediaItemData>()
  private readonly ownedSnapshots = new Set<UnifiedMediaItemData>()
  private exportAbort = new AbortController()

  private getExportMedia = (id: string) =>
    this.linkedSnapshots.get(id) ?? this.config.getMediaItem(id)

  // 轨迹描述取导出开始时的快照，解码器使用本次导出的已验证资源。
  private getTrackingMedia = (id: string) => {
    const snapshot = this.trackingMedia.get(id)
    const media = this.getExportMedia(id)
    if (!snapshot || !media) return
    snapshot.runtime.bunny = media.runtime.bunny
    return snapshot
  }

  private async prepareLinkedMedia(): Promise<void> {
    const usedIds = new Set(this.config.timelineItems.map((item) => item.mediaItemId))
    const linkedMedia = [...usedIds].flatMap((id) => {
      const media = id ? this.config.getMediaItem(id) : undefined
      return media?.source.type === 'linked-file' ? [media] : []
    })
    if (!linkedMedia.length) return
    this.reportProgress(VERIFYING_LINKED_MEDIA_STAGE, 0)

    const { workspaceKey, projectId } = assetPersistenceService.captureContext()
    const linkedReader = workspaceKey
      ? createLinkedMediaReader({ workspaceKey, projectId }, fileSystemService)
      : undefined
    const issues: LinkedMediaExportError['issues'] = []
    const signal = this.exportAbort.signal
    for (const media of linkedMedia) {
      signal.throwIfAborted()
      try {
        if (getVerifiedMediaFile(media)) {
          this.linkedSnapshots.set(media.id, media)
          continue
        }
        const file = await assetPersistenceService.loadMediaFile(media, {
          verifyContent: true,
          signal,
          linkedReader,
        })
        const snapshot = await decodeVerifiedMedia(media, file)
        this.ownedSnapshots.add(snapshot)
        this.linkedSnapshots.set(media.id, snapshot)
      } catch (error) {
        signal.throwIfAborted()
        issues.push({ name: media.name, issue: toLinkedMediaError(error).issue })
      }
    }
    signal.throwIfAborted()
    if (issues.length) throw new LinkedMediaExportError(issues)
  }

  private throwMediaReadError(item: UnifiedTimelineItemData, error: unknown): never {
    const linked = item.mediaItemId && this.linkedSnapshots.get(item.mediaItemId)
    if (linked)
      throw new LinkedMediaExportError([
        { name: linked.name, issue: toLinkedMediaError(error).issue },
      ])
    throw error
  }

  constructor(config: ExportProjectOptions) {
    this.config = {
      ...config,
      tracks: config.tracks.map((t) => ({ ...t })),
      timelineItems: config.timelineItems.map((item) => TimelineItemFactory.clone(item)),
    }
    if (config.exportType === 'video') {
      for (const id of new Set(config.timelineItems.map((clip) => clip.mediaItemId))) {
        const media = config.getMediaItem(id)
        this.maskSnapshots.set(
          id,
          media?.metadata?.subjectMasks?.map((mask) => ({ ...mask })) ?? [],
        )
        if (!media?.metadata?.subjectTracks?.length) continue
        this.trackingMedia.set(id, {
          ...media,
          metadata: {
            ...media.metadata,
            subjectTracks: media.metadata.subjectTracks.map((track) => ({ ...track })),
          },
          runtime: { trackingCache: trackingCache(media) },
        })
      }
    }
    this.frameRate = config.frameRate ?? RENDERER_FPS
    console.log(`✅ 导出帧率设置为: ${this.frameRate}fps`)
    this.customEffectItems = (config.customEffectItems ?? []).map(cloneCustomEffectTimelineItem)
  }

  /**
   * 创建 Canvas
   */
  private createCanvas(width: number, height: number): WebGLExportRenderer {
    // 创建离屏 Canvas（不添加到 DOM）
    this.webglRenderer = new WebGLExportRenderer({
      width,
      height,
      projectSize: this.config.projectSize,
      getTrack: (trackId: string) => {
        const track = this.config.tracks.find((item) => item.id === trackId)
        return track
          ? {
              isVisible: track.isVisible,
            }
          : undefined
      },
      getMediaItem: this.getExportMedia,
      trackIndexMap: () => new Map(this.config.tracks.map((track, index) => [track.id, index])),
    })
    this.canvas = this.webglRenderer.canvas

    console.log(`✅ 创建导出 WebGL Canvas: ${width}x${height}`)
    return this.webglRenderer
  }

  /**
   * 克隆并重建时间轴项目
   */
  private async rebuildTimelineItems(
    snapshotItems: UnifiedTimelineItemData<MediaType>[],
    getMediaItem: (id: string) => UnifiedMediaItemData | undefined,
  ): Promise<UnifiedTimelineItemData<MediaType>[]> {
    const clonedItems = this.clonedTimelineItems
    clonedItems.length = 0
    this.clipRuntimes.clear()

    for (const clonedItem of snapshotItems) {
      const mediaItem = getMediaItem(clonedItem.mediaItemId)
      if (!mediaItem) {
        throw new Error(`找不到媒体项目: ${clonedItem.mediaItemId}`)
      }

      await setupTimelineItemBunny(clonedItem, {
        ...mediaItem,
        metadata: { ...mediaItem.metadata, subjectMasks: this.maskSnapshots.get(mediaItem.id) },
      }).catch((error) => this.throwMediaReadError(clonedItem, error))

      const runtime = clonedItem.runtime.clipRuntime
      if (runtime) {
        this.clipRuntimes.set(clonedItem.id, runtime)
      }

      clonedItems.push(clonedItem)
    }

    return clonedItems
  }
  /**
   * 渲染帧并收集音频
   */
  private async renderFrameAndCollectAudio(
    currentTimeN: number,
  ): Promise<Map<string, AudioBufferWithVolume>> {
    const audioBuffersMap = new Map<string, AudioBufferWithVolume>()
    const visualFrames = new Map<string, VisualFrame>()
    const frameIn30fps = Math.round(currentTimeN * (RENDERER_FPS / this.frameRate))

    await Promise.all(
      this.clonedTimelineItems.map(async (item) => {
        applyAnimationToConfig(item, frameIn30fps)
        const runtime = item.runtime.clipRuntime
        if (!runtime) return
        if (
          frameIn30fps < item.timeRange.timelineStartTime ||
          frameIn30fps >= item.timeRange.timelineEndTime
        ) {
          return
        }

        const hasVisualMedia =
          TimelineItemQueries.isVideoTimelineItem(item) ||
          TimelineItemQueries.isImageTimelineItem(item)
        const visualPromise =
          runtime.capabilities.visual && hasVisualMedia
            ? runtime.waitVisualFrame(frameIn30fps, { signal: this.exportAbort.signal })
            : Promise.resolve(null)
        const audioPromise = runtime.capabilities.audio
          ? runtime
              .waitAudioFrames(frameIn30fps, { signal: this.exportAbort.signal })
              .catch((error) => this.throwMediaReadError(item, error))
          : Promise.resolve([])
        const [visualFrame, audio] = await Promise.all([visualPromise, audioPromise])

        if (runtime.capabilities.visual && hasVisualMedia) {
          if (!visualFrame) {
            throw new Error(`frame_unavailable：必要视觉帧不可用 ${item.id}`)
          }
          visualFrames.set(item.id, visualFrame)
        }

        const track = this.config.tracks.find((trackItem) => trackItem.id === item.trackId)
        const isTrackMuted = track?.isMuted ?? false
        const audioConfig = (
          TimelineItemQueries.getResolvedRenderConfig(item) as {
            audio?: { isMuted?: boolean; volume?: number }
          }
        ).audio
        const isItemMuted = audioConfig?.isMuted ?? false
        if (!isTrackMuted && !isItemMuted && audio.length > 0) {
          audioBuffersMap.set(item.id, {
            buffers: [...audio],
            volume: audioConfig?.volume ?? 1,
          })
        }
      }),
    )

    if (!this.webglRenderer) {
      throw new Error('WebGL 导出渲染器未初始化')
    }

    this.applyMotion?.(frameIn30fps)
    await this.webglRenderer.render(
      this.clonedTimelineItems,
      frameIn30fps,
      visualFrames,
      this.customEffectItems,
    )
    return audioBuffersMap
  }

  /** 仅收集导出音频，不渲染 Canvas。 */
  private async collectAudioOnly(
    currentTimeN: number,
  ): Promise<Map<string, AudioBufferWithVolume>> {
    const audioBuffersMap = new Map<string, AudioBufferWithVolume>()
    const frameIn30fps = Math.round(currentTimeN * (RENDERER_FPS / this.frameRate))

    await Promise.all(
      this.clonedTimelineItems.map(async (item) => {
        applyAnimationToConfig(item, frameIn30fps)
        const runtime = item.runtime.clipRuntime
        if (!runtime?.capabilities.audio) return
        if (
          frameIn30fps < item.timeRange.timelineStartTime ||
          frameIn30fps >= item.timeRange.timelineEndTime
        ) {
          return
        }

        const track = this.config.tracks.find((trackItem) => trackItem.id === item.trackId)
        const isTrackMuted = track?.isMuted ?? false
        const audioConfig = (
          TimelineItemQueries.getResolvedRenderConfig(item) as {
            audio?: { isMuted?: boolean; volume?: number }
          }
        ).audio
        const isItemMuted = audioConfig?.isMuted ?? false
        const audio = await runtime
          .waitAudioFrames(frameIn30fps, { signal: this.exportAbort.signal })
          .catch((error) => this.throwMediaReadError(item, error))
        if (!isTrackMuted && !isItemMuted && audio.length > 0) {
          audioBuffersMap.set(item.id, {
            buffers: [...audio],
            volume: audioConfig?.volume ?? 1,
          })
        }
      }),
    )

    return audioBuffersMap
  }
  /**
   * 初始化音频渲染器
   */
  private async initializeAudioRenderer(): Promise<void> {
    // 初始化 AudioSegmentRenderer（传入 clipsMap）
    this.audioSegmentRenderer = new AudioSegmentRenderer({
      clips: this.clipRuntimes,
      segmentDuration: 1.0, // 1 秒分段
      overlapDuration: 0.1, // 0.1 秒重叠
      sampleRate: AUDIO_DEFAULT_SAMPLE_RATE,
      numberOfChannels: 2,
    })

    // 设置 AudioSource
    if (this.audioSource) {
      this.audioSegmentRenderer.setAudioSource(this.audioSource)
    }
  }

  /**
   * 计算总帧数
   */
  private calculateTotalFrames(): number {
    const totalFrames = calculateExportTotalFrames(
      this.clonedTimelineItems,
      this.customEffectItems,
      this.frameRate,
    )
    console.log(`📊 导出总帧数: ${totalFrames}帧@${this.frameRate}fps`)
    return totalFrames
  }

  /**
   * 报告进度
   */
  private reportProgress(stage: string, progress: number, details?: string): void {
    this.config.onProgress?.(stage, progress, details)
  }

  /**
   * 主导出流程
   */
  async export(): Promise<Uint8Array> {
    try {
      this.isExporting = true
      this.shouldCancel = false
      this.exportAbort = new AbortController()

      const exportType = this.config.exportType
      const isAudioOnly = exportType === 'audio'

      const visible = (id: string) =>
        this.config.tracks.find((t) => t.id === id)?.isVisible === true
      // 降帧率导出可能整段跳过一个单帧效果。与 renderFrameAndCollectAudio 的 round 保持一致。
      const effects = this.customEffectItems.filter((item) => {
        const { timelineStartTime: start, timelineEndTime: end } = item.timeRange
        const first = Math.max(0, Math.ceil(((start - 0.5) * this.frameRate) / RENDERER_FPS))
        return visible(item.trackId) && Math.round(first * (RENDERER_FPS / this.frameRate)) < end
      })
      let effectSources = new Set<string>()
      await this.prepareLinkedMedia()

      // 阶段 1: 初始化
      if (isAudioOnly) {
        this.reportProgress('初始化', 0, '准备音频导出...')
        // 音频导出不需要 Canvas
      } else {
        this.reportProgress('初始化', 0, '创建 Canvas...')
        const renderer = this.createCanvas(this.config.videoWidth, this.config.videoHeight)
        await renderer.compileCustomEffects(
          effects,
          this.exportAbort.signal,
          this.config.recompilePreviewPackage,
        )
        effectSources = await abortable(
          prepareEffectSubjectTracks(
            effects,
            this.config.timelineItems,
            this.getTrackingMedia,
            async (media) => {
              await this.config.prepareMedia?.(media.id)
              media.runtime.bunny = this.getExportMedia(media.id)?.runtime.bunny
            },
            this.exportAbort.signal,
          ),
          this.exportAbort.signal,
        )
      }

      // 阶段 2: 克隆项目
      this.reportProgress('准备', 5, '克隆时间轴项目...')
      this.clonedTimelineItems = await this.rebuildTimelineItems(
        this.config.timelineItems,
        this.getExportMedia,
      )

      if (!isAudioOnly) {
        const motionClips = orderedMotionClips(
          this.clonedTimelineItems,
          (item) => visible(item.trackId) || effectSources.has(item.id),
        )
        this.applyMotion = await abortable(
          prepareMotionFollow(motionClips, this.getTrackingMedia),
          this.exportAbort.signal,
        )
      }

      // 阶段 3: 创建 MediaBunny 组件
      this.reportProgress('准备', 10, '初始化编码器...')

      // 根据导出类型选择格式
      const outputFormat = isAudioOnly ? new Mp3OutputFormat() : new Mp4OutputFormat()

      this.output = new Output({
        format: outputFormat,
        target: new BufferTarget(),
      })

      // 只在视频导出时创建 CanvasSource
      if (!isAudioOnly) {
        this.canvasSource = new CanvasSource(this.canvas!, {
          codec: 'avc',
          quality: this.config.videoQuality,
        })
      }

      this.audioSource = new AudioSampleSource({
        codec: 'mp3',
        quality: this.config.audioQuality,
      })

      // 阶段 4: 初始化音频渲染器
      await this.initializeAudioRenderer()

      // 阶段 5: 添加轨道并启动
      if (!isAudioOnly && this.canvasSource) {
        this.output.addVideoTrack(this.canvasSource, {
          frameRate: this.frameRate,
        })
      }
      this.output.addAudioTrack(this.audioSource)

      await this.output.start()

      // 阶段 6: 渲染循环
      const totalFrames = this.calculateTotalFrames()
      const frameDuration = 1 / this.frameRate
      let lastTriggerFrame = -1 // 记录最后一次触发音频渲染的帧号

      for (let frameN = 0; frameN < totalFrames; frameN++) {
        // 检查取消
        if (this.shouldCancel) {
          await this.output.cancel()
          throw new ExportCancelledError()
        }

        // 渲染当前帧并收集音频（音频导出时跳过渲染，只收集音频）
        const audioBuffersMap = isAudioOnly
          ? await this.collectAudioOnly(frameN)
          : await this.renderFrameAndCollectAudio(frameN)

        // 添加视频帧（仅在视频导出时）
        if (!isAudioOnly && this.canvasSource) {
          const timestamp = frameN / this.frameRate
          await this.canvasSource.add(timestamp, frameDuration)
        }

        // 收集音频缓冲到缓冲区
        for (const [itemId, audioBufferWithVolume] of audioBuffersMap.entries()) {
          await this.audioSegmentRenderer!.collectAudioBuffers(
            audioBufferWithVolume.buffers,
            itemId,
            audioBufferWithVolume.volume,
          )
        }

        // 动态计算音频渲染触发点（基于目标帧率）
        const framesPerSecond = this.frameRate
        const bufferFrames = Math.round(framesPerSecond * 2) // 2秒缓冲
        const triggerInterval = Math.round(framesPerSecond) // 每秒触发一次

        if (frameN >= bufferFrames - 1 && (frameN + 1 - bufferFrames) % triggerInterval === 0) {
          const segmentStartTime = Math.floor((frameN - bufferFrames + 1) / triggerInterval) * 1.0
          await this.audioSegmentRenderer!.renderFixedSegment(segmentStartTime)
          lastTriggerFrame = frameN
        }
        /**
         * 计算模拟音频渲染进度
         * [0-170]帧
         * 0-59  ： frameN=59, segmentStartTime=0
         * 60-89 : frameN=89, segmentStartTime=1
         * 90-119: frameN=119, segmentStartTime=2
         * 120-149: frameN=149, segmentStartTime=3
         * 150-170: 不触发
         */

        // 更新进度（10% - 95%）
        const progress = 10 + ((frameN + 1) / totalFrames) * 85
        this.reportProgress('渲染', progress, `${frameN + 1}/${totalFrames}`)
      }

      // 处理最后部分
      const bufferFrames = Math.round(this.frameRate * 2)
      const triggerInterval = Math.round(this.frameRate)

      if (lastTriggerFrame >= 0) {
        // 有触发过音频渲染，且还有剩余帧
        const lastRenderedSegmentIndex = Math.floor(
          (lastTriggerFrame - bufferFrames + 1) / triggerInterval,
        )
        const finalSegmentStartTime = (lastRenderedSegmentIndex + 1) * 1.0
        const totalDuration = totalFrames / this.frameRate
        await this.audioSegmentRenderer!.finalize(finalSegmentStartTime, totalDuration)
      } else if (lastTriggerFrame < 0) {
        // 总帧数小于缓冲帧数，没有触发过任何段，需要从头处理
        const totalDuration = totalFrames / this.frameRate
        await this.audioSegmentRenderer!.finalize(0, totalDuration)
      }

      // 阶段 7: 完成音频渲染
      this.reportProgress('完成', 95, '处理音频...')
      // 音频渲染已经在主循环中处理完成

      // Re-check readability of the snapshots, including files fully cached by the decoder.
      const issues: LinkedMediaExportError['issues'] = []
      for (const media of this.linkedSnapshots.values()) {
        try {
          await getVerifiedMediaFile(media)?.slice(0, 1).arrayBuffer()
        } catch (error) {
          issues.push({ name: media.name, issue: toLinkedMediaError(error).issue })
        }
      }
      this.exportAbort.signal.throwIfAborted()
      if (issues.length) throw new LinkedMediaExportError(issues)

      // 阶段 8: 关闭并完成
      if (this.canvasSource) {
        this.canvasSource.close()
      }
      this.audioSource.close()
      await this.output.finalize()

      // 阶段 9: 获取结果
      this.reportProgress('完成', 100, '导出完成')
      const target = this.output.target as BufferTarget
      const buffer = target.buffer
      if (!buffer) {
        throw new Error('导出失败：未生成缓冲区')
      }

      return new Uint8Array(buffer)
    } catch (error) {
      // 区分取消操作和其他错误
      if (this.output?.state === 'started') await this.output.cancel().catch(() => {})
      if (error instanceof ExportCancelledError) {
        console.log('⚠️ 导出已取消')
      } else {
        console.error('❌ 导出失败:', error)
      }
      throw error
    } finally {
      await this.cleanup()
    }
  }

  /**
   * 取消导出
   */
  cancel(): void {
    this.shouldCancel = true
    this.exportAbort.abort(new ExportCancelledError())
  }

  /**
   * 清理资源
   */
  private async cleanup(): Promise<void> {
    console.log('🧹 清理导出资源...')

    this.audioSegmentRenderer?.dispose()
    await Promise.allSettled(
      [...this.clipRuntimes.values()].map((runtime) =>
        runtime.dispose().catch((error) => console.warn('导出片段清理失败', error)),
      ),
    )
    this.clipRuntimes.clear()
    this.applyMotion = undefined
    this.clonedTimelineItems = []
    await Promise.allSettled([...this.ownedSnapshots].map(disposeVerifiedMedia))
    this.maskSnapshots.clear()
    this.trackingMedia.clear()
    for (const item of this.customEffectItems) item.runtime.pinnedSubjectTracks = undefined
    this.ownedSnapshots.clear()
    this.linkedSnapshots.clear()

    // Canvas 会被垃圾回收，无需手动清理
    this.webglRenderer?.dispose()
    this.webglRenderer = null
    this.canvas = null

    this.isExporting = false
    console.log('✅ 导出资源清理完成')
  }
}

/**
 * 可取消的导出项目为 MP4 文件
 * 返回取消函数，允许外部调用取消导出
 * @param options 导出项目参数
 * @param onSuccess 导出成功回调
 * @param onError 导出失败回调
 * @param onCancel 导出取消回调
 * @returns 取消函数
 */
export function exportProjectWithCancel(
  options: ExportProjectOptions,
  onSuccess?: () => void,
  onError?: (error: Error) => void,
  onCancel?: () => void,
): () => void {
  // 创建导出管理器实例
  const manager = new ExportManager(options)

  // 执行导出并保存文件
  manager
    .export()
    .then(async (data) => {
      // 根据导出类型确定文件扩展名和 MIME 类型
      const exportType = options.exportType
      const isAudioOnly = exportType === 'audio'

      const mimeType = isAudioOnly ? 'audio/mpeg' : 'video/mp4'
      const fileExtension = isAudioOnly ? 'mp3' : 'mp4'

      // 保存文件
      const blob = new Blob([data.buffer as ArrayBuffer], { type: mimeType })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${options.projectName}.${fileExtension}`
      a.click()
      URL.revokeObjectURL(url)

      console.log(`✅ 项目导出成功（${isAudioOnly ? '音频' : '视频'}）`)
      onSuccess?.()
    })
    .catch((error) => {
      // 区分取消操作和其他错误
      if (error instanceof ExportCancelledError) {
        console.log('⚠️ 导出已取消')
        onCancel?.()
      } else {
        console.error('❌ 导出失败:', error)
        onError?.(error instanceof Error ? error : new Error(String(error)))
      }
    })

  // 返回取消函数
  return () => manager.cancel()
}

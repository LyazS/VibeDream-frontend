import type { MaskPlane } from '@/core/segmentation/frames'
import type { VideoSample, WrappedAudioBuffer } from 'mediabunny'
import type { MediaType } from '@/core/mediaitem/types'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'

/** 描述一个时间轴片段支持的媒体读取能力。 */
export interface ClipCapabilities {
  /** 是否能够提供视觉帧。 */
  readonly visual: boolean
  /** 是否能够提供音频块。 */
  readonly audio: boolean
  /** 是否支持等待目标帧或目标音频的精确读取。 */
  readonly exact: boolean
}

/** 片段准备阶段的可选参数。 */
export interface PrepareOptions {
  /** 用于中止准备操作的信号。 */
  readonly signal?: AbortSignal
}

/** 预览视觉帧请求的可选参数。 */
export interface PreviewRequestOptions {
  /** 用于中止后台读取的信号。 */
  readonly signal?: AbortSignal
}

/** 精确读取请求的可选参数。 */
export interface ExactReadOptions {
  /** 用于中止等待操作的信号。 */
  readonly signal?: AbortSignal
}

/** 预览音频请求的可选参数。 */
export interface PreviewAudioRequestOptions extends PreviewRequestOptions {
  /** 预读的音频头帧数，省略时使用默认播放提前量。 */
  readonly audioHeadFrame?: number
}

/** 预览资源释放的可选行为。 */
export interface ReleasePreviewResourcesOptions {
  /** 保留当前已解码、正在上屏的视觉帧，供定位过程中继续显示。 */
  readonly keepVisualFrame?: boolean
}

/** 单次渲染使用的视觉帧快照。 */
export interface VisualFrame {
  /** 独立灰度素材的原始 Y 值，与片段另行绑定的主体蒙版相互独立。 */
  readonly grayPlane?: MaskPlane
  readonly maskPlane?: MaskPlane
  /** 创建这份视觉帧时对应的片段时间范围。 */
  readonly timeRange: Readonly<UnifiedTimeRange>
  /** 这份帧在时间轴上的展示帧号。 */
  readonly frameNumber: number
  /** 视频素材的解码样本。 */
  readonly videoSample?: VideoSample
  /** 图片素材的位图。 */
  readonly imageBitmap?: ImageBitmap
  /** 素材需要应用的顺时针旋转角度。 */
  readonly clockwiseRotation: number
}

/** 按素材帧批量读取时返回的临时视觉帧。 */
export interface IteratedVisualFrame {
  /** 当前结果对应的素材帧位置。 */
  readonly clipFrame: number
  /** 当前迭代期间有效的临时视频帧，由 runtime 在迭代结束时关闭。 */
  readonly videoFrame: VideoFrame | null
  /** 素材需要应用的顺时针旋转角度。 */
  readonly clockwiseRotation: number
}

/** runtime 返回的音频块类型。 */
export type AudioChunk = WrappedAudioBuffer

/** 接收预览音频块的回调。 */
export type AudioChunkCallback = (chunk: AudioChunk) => void | Promise<void>

/** 单个时间轴片段的统一媒体读取接口。 */
export interface TimelineClipRuntime {
  /** 当前片段的媒体类型。 */
  readonly mediaType: MediaType
  /** 当前片段支持的读取能力。 */
  readonly capabilities: ClipCapabilities
  /** 当前片段的时间范围快照。 */
  readonly timeRange: Readonly<UnifiedTimeRange>

  /** 准备片段的解码资源。 */
  prepare(options?: PrepareOptions): Promise<void>
  /** 非阻塞读取预览帧。返回的缓存帧由 runtime 持有，调用方需在异步等待前消费。 */
  peekVisualFrame(timelineFrame: number, options?: PreviewRequestOptions): VisualFrame | null
  /** 等待并返回指定时间轴帧的精确视觉帧。 */
  waitVisualFrame(timelineFrame: number, options?: ExactReadOptions): Promise<VisualFrame | null>
  /** 按素材帧位置顺序批量读取临时视频帧。 */
  iterateVisualFrames(
    clipFrames: Iterable<number>,
    options?: ExactReadOptions,
  ): AsyncGenerator<IteratedVisualFrame, void, unknown>
  /** 请求预览音频，并通过回调逐块交付。 */
  requestAudioFrames(
    timelineFrame: number,
    onChunk: AudioChunkCallback,
    options?: PreviewAudioRequestOptions,
  ): Promise<void>
  /** 等待并返回指定时间轴帧对应的音频块。 */
  waitAudioFrames(timelineFrame: number, options?: ExactReadOptions): Promise<readonly AudioChunk[]>
  /** 更新片段时间范围并使旧缓存失效。 */
  setTimeRange(timeRange: UnifiedTimeRange): void
  /** 释放预览路径持有的解码器和视觉帧资源，同时保留 runtime 供后续复用。 */
  releasePreviewResources(options?: ReleasePreviewResourcesOptions): void
  /** 返回素材时间和时间轴时间之间的播放速率。 */
  getPlaybackRate(): number
  /** 创建拥有独立缓存和读取状态的 runtime 副本。 */
  clone(): TimelineClipRuntime
  /** 释放 runtime 持有的解码器和帧资源。 */
  dispose(): Promise<void>
}

/** 创建片段 runtime 所需的媒体资源和时间范围。 */
export interface CreateTimelineClipRuntimeOptions {
  /** 片段的媒体类型。 */
  readonly mediaType: MediaType
  /** 片段在时间轴和素材中的时间范围。 */
  readonly timeRange: UnifiedTimeRange
  /** 视频或音频片段使用的 MediaBunny 媒体资源。 */
  readonly bunnyMedia?: BunnyMedia
  /** 图片片段使用的位图资源。 */
  readonly imageBitmap?: ImageBitmap
}

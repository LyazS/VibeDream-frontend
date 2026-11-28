import type {
  AudioChunk,
  AudioChunkCallback,
  ClipCapabilities,
  IteratedVisualFrame,
  ExactReadOptions,
  PrepareOptions,
  PreviewAudioRequestOptions,
  PreviewRequestOptions,
  TimelineClipRuntime,
  VisualFrame,
} from './TimelineClipRuntime'
import type { UnifiedTimeRange } from '@/core/types/timeRange'

/** 复制图片片段时间范围，避免暴露内部可变对象。 */
function cloneTimeRange(timeRange: Readonly<UnifiedTimeRange>): UnifiedTimeRange {
  return {
    timelineStartTime: timeRange.timelineStartTime,
    timelineEndTime: timeRange.timelineEndTime,
    clipStartTime: timeRange.clipStartTime,
    clipEndTime: timeRange.clipEndTime,
  }
}

/** 判断目标帧是否位于图片片段的时间范围内。 */
function isFrameInRange(frame: number, timeRange: Readonly<UnifiedTimeRange>): boolean {
  return frame >= timeRange.timelineStartTime && frame < timeRange.timelineEndTime
}

/** 在返回静态帧前处理取消信号。 */
function throwIfAborted(signal?: AbortSignal): void {
  signal?.throwIfAborted()
}

/** 使用媒体库 ImageBitmap 提供视觉帧的静态片段 runtime。 */
export class StaticTimelineClipRuntime implements TimelineClipRuntime {
  readonly capabilities: ClipCapabilities = {
    visual: true,
    audio: false,
    exact: true,
  }

  /** 图片片段的当前时间范围。 */
  private range: UnifiedTimeRange
  /** 标记 runtime 是否已经释放。 */
  private disposed = false

  /** 创建一个绑定图片资源和时间范围的 runtime。 */
  constructor(
    readonly mediaType: 'image',
    private readonly imageBitmap: ImageBitmap,
    timeRange: UnifiedTimeRange,
  ) {
    this.range = cloneTimeRange(timeRange)
  }

  /** 返回图片片段当前的时间范围。 */
  get timeRange(): Readonly<UnifiedTimeRange> {
    return this.range
  }

  /** 图片没有额外解码器，只需检查取消状态。 */
  async prepare(options: PrepareOptions = {}): Promise<void> {
    throwIfAborted(options.signal)
    if (this.disposed) return
  }

  /** 非阻塞返回静态图片帧。 */
  peekVisualFrame(timelineFrame: number, options: PreviewRequestOptions = {}): VisualFrame | null {
    throwIfAborted(options.signal)
    return this.getVisualFrame(timelineFrame)
  }

  /** 精确返回指定时间轴帧的图片快照。 */
  async waitVisualFrame(
    timelineFrame: number,
    options: ExactReadOptions = {},
  ): Promise<VisualFrame | null> {
    throwIfAborted(options.signal)
    return this.getVisualFrame(timelineFrame)
  }

  /** 图片没有素材视频帧，批量视觉读取返回空序列。 */
  async *iterateVisualFrames(
    _clipFrames: Iterable<number>,
    options: ExactReadOptions = {},
  ): AsyncGenerator<IteratedVisualFrame, void, unknown> {
    throwIfAborted(options.signal)
    if (this.disposed) return
  }

  /** 图片片段不产生音频，保留统一接口实现。 */
  async requestAudioFrames(
    timelineFrame: number,
    _onChunk: AudioChunkCallback,
    options: PreviewAudioRequestOptions = {},
  ): Promise<void> {
    throwIfAborted(options.signal)
    if (!isFrameInRange(timelineFrame, this.range)) return
  }

  /** 图片片段始终返回空音频结果。 */
  async waitAudioFrames(
    timelineFrame: number,
    options: ExactReadOptions = {},
  ): Promise<readonly AudioChunk[]> {
    throwIfAborted(options.signal)
    if (!isFrameInRange(timelineFrame, this.range)) return []
    return []
  }

  /** 更新图片片段的时间范围。 */
  setTimeRange(timeRange: UnifiedTimeRange): void {
    if (!this.disposed) this.range = cloneTimeRange(timeRange)
  }

  /** 图片 runtime 不持有可淘汰的预览解码资源。 */
  releasePreviewResources(): void {}

  /** 静态图片不改变播放速率。 */
  getPlaybackRate(): number {
    return 1
  }

  /** 创建共享同一 ImageBitmap、但拥有独立生命周期的 clone。 */
  clone(): TimelineClipRuntime {
    return new StaticTimelineClipRuntime('image', this.imageBitmap, this.range)
  }

  /** 标记图片 runtime 已释放。 */
  async dispose(): Promise<void> {
    this.disposed = true
  }

  /** 创建指定时间轴帧的图片视觉快照。 */
  private getVisualFrame(timelineFrame: number): VisualFrame | null {
    if (this.disposed || !isFrameInRange(timelineFrame, this.range)) return null
    return {
      timeRange: this.range,
      frameNumber: timelineFrame,
      imageBitmap: this.imageBitmap,
      clockwiseRotation: 0,
    }
  }
}

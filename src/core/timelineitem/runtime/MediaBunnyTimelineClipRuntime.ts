import { abortable } from '@/core/utils/abortable'
import {
  assertMaskSample,
  decodeMaskSample,
  sampleTime,
  sourceFrameAt,
} from '@/core/segmentation/frames'
import {
  AUDIO_ANOMALY_THRESHOLD,
  AUDIO_SCHEDULE_AHEAD,
  RENDERER_FPS,
  VIDEO_SEEK_THRESHOLD,
} from '@/core/mediabunny/constant'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import type { AnyIterable, VideoSample, WrappedAudioBuffer } from 'mediabunny'
import type {
  AudioChunk,
  ClipCapabilities,
  ExactReadOptions,
  IteratedVisualFrame,
  PrepareOptions,
  PreviewAudioRequestOptions,
  PreviewRequestOptions,
  ReleasePreviewResourcesOptions,
  TimelineClipRuntime,
  VisualFrame,
} from './TimelineClipRuntime'
import { MediaBunnyExactReader } from './MediaBunnyExactReader'
import type { UnifiedTimeRange } from '@/core/types/timeRange'

type VideoSamplesAtTimestamps = (
  timestamps: AnyIterable<number>,
) => AsyncGenerator<VideoSample | null, void, unknown>
type VideoSampleGetter = (timestamp: number) => Promise<VideoSample | null>
type PreviewVideoSample = {
  frameNumber: number
  videoSample: VideoSample
}
type AudioBuffers = (
  startTimestamp?: number,
  endTimestamp?: number,
) => AsyncGenerator<WrappedAudioBuffer, void, unknown>

/** 复制时间范围，避免 runtime 暴露可变的内部对象。 */
function cloneTimeRange(timeRange: Readonly<UnifiedTimeRange>): UnifiedTimeRange {
  return {
    timelineStartTime: timeRange.timelineStartTime,
    timelineEndTime: timeRange.timelineEndTime,
    clipStartTime: timeRange.clipStartTime,
    clipEndTime: timeRange.clipEndTime,
  }
}

/** 判断目标帧是否落在片段的左闭右开时间范围内。 */
function isFrameInRange(frame: number, timeRange: Readonly<UnifiedTimeRange>): boolean {
  return frame >= timeRange.timelineStartTime && frame < timeRange.timelineEndTime
}

/** 在开始新的异步读取前检查调用方是否已取消请求。 */
function throwIfAborted(signal?: AbortSignal): void {
  signal?.throwIfAborted()
}

/** 直接使用 BunnyMedia 持有的 MediaBunny Sink 的视频和音频时间轴片段 runtime。 */
export class MediaBunnyTimelineClipRuntime implements TimelineClipRuntime {
  readonly capabilities: ClipCapabilities

  /** 共享的媒体输入和 Sink 所有权由 BunnyMedia 持有。 */
  private readonly bunnyMedia: BunnyMedia
  /** 当前片段的可变时间范围副本。 */
  private range: UnifiedTimeRange
  /** 当前 runtime 使用的固定范围精确读取器。 */
  private exactReader: MediaBunnyExactReader | null = null
  private rangeVersion = 0
  /** 预览渲染当前持有的视觉帧缓存。 */
  private previewVisualFrame: VisualFrame | null = null
  /** 精确读取当前持有的视觉帧。 */
  private exactVisualFrame: VisualFrame | null = null
  /** 标记 runtime 是否已进入释放状态。 */
  private disposed = false
  /** 幂等的释放任务，保证多个调用方共享同一次清理。 */
  private disposePromise: Promise<void> | null = null

  /** MediaBunny Sink 的读取入口在 BunnyMedia ready 后解析。 */
  private videoSamplesAtTimestamps: VideoSamplesAtTimestamps | null = null
  private videoGetSample: VideoSampleGetter | null = null
  private audioBuffers: AudioBuffers | null = null

  /** 预览专用的视频迭代器和预取样本。 */
  private previewVideoIterator: AsyncGenerator<VideoSample | null, void, unknown> | null = null
  private previewIteratorFrame = 0n
  private previewNextVideoSample: VideoSample | null = null
  private previewHasNextVideoSample = false
  private previewVideoIteratorDone = false
  private previewNeedResetVideo = true
  /** 预览视频 iterator 对应的时间范围版本。 */
  private previewVideoRangeVersion = -1

  /** 预览读取只保留一个后台任务，并合并到最新目标帧。 */
  private previewTask: Promise<void> | null = null
  private previewTargetFrame: number | null = null
  private previewRequestVersion = 0
  /** 预览资源释放代次，用于取消正在重建 iterator 的异步任务。 */
  private previewResourceVersion = 0

  /** 预览专用的音频迭代器和时间游标。 */
  private previewAudioIterator: AsyncGenerator<WrappedAudioBuffer, void, unknown> | null = null
  private previewAudioInTime = 0
  private previewNeedResetAudio = true
  /** 预览音频 iterator 对应的时间范围版本。 */
  private previewAudioRangeVersion = -1
  private previewAudioReadTail: Promise<void> = Promise.resolve()

  /** 创建一个绑定片段时间范围的 MediaBunny runtime。 */
  constructor(
    readonly mediaType: 'video' | 'audio',
    bunnyMedia: BunnyMedia,
    timeRange: UnifiedTimeRange,
  ) {
    this.bunnyMedia = bunnyMedia
    this.validateTimeRange(timeRange)
    this.range = cloneTimeRange(timeRange)
    this.capabilities = {
      visual: mediaType === 'video',
      audio: true,
      exact: true,
    }
  }

  /** 返回当前片段时间范围的只读视图。 */
  get timeRange(): Readonly<UnifiedTimeRange> {
    return this.range
  }

  /** 准备预览视频首帧和预览音频读取游标。 */
  async prepare(options: PrepareOptions = {}): Promise<void> {
    throwIfAborted(options.signal)
    if (this.disposed) return

    await this.ensureReaders()
    throwIfAborted(options.signal)
    if (this.disposed) return

    const prepareTasks: Promise<void>[] = []
    if (this.capabilities.visual && this.videoSamplesAtTimestamps) {
      prepareTasks.push(this.preparePreviewVideo(options.signal))
    }

    if (this.audioBuffers) {
      const startTime =
        this.getClipFrameForTimelineFrame(BigInt(this.range.timelineStartTime), 0n) / RENDERER_FPS
      prepareTasks.push(
        this.resetPreviewAudioIterator(startTime).then(() => {
          this.previewAudioInTime = startTime
        }),
      )
    }

    await Promise.all(prepareTasks)
    throwIfAborted(options.signal)
  }

  /** 非阻塞读取视觉帧，缓存未命中时只启动一个最新目标的后台读取。 */
  peekVisualFrame(timelineFrame: number, options: PreviewRequestOptions = {}): VisualFrame | null {
    throwIfAborted(options.signal)
    if (this.disposed || !this.capabilities.visual || !isFrameInRange(timelineFrame, this.range)) {
      return null
    }

    this.previewRequestVersion++
    this.previewTargetFrame = timelineFrame

    const cachedFrame = this.previewVisualFrame
    if (cachedFrame?.frameNumber === timelineFrame) {
      this.previewTargetFrame = null
      return cachedFrame
    }

    this.startPreviewTask()
    return cachedFrame
  }

  /** 等待目标视觉帧完成，供导出和截帧使用。 */
  async waitVisualFrame(
    timelineFrame: number,
    options: ExactReadOptions = {},
  ): Promise<VisualFrame | null> {
    throwIfAborted(options.signal)
    if (this.disposed || !this.capabilities.visual || !isFrameInRange(timelineFrame, this.range)) {
      return null
    }

    if (this.exactVisualFrame?.frameNumber === timelineFrame) {
      return this.exactVisualFrame
    }

    const reader = this.getExactReader()
    const videoSample = await reader.readVisualFrame(timelineFrame, options.signal)
    if (!videoSample) {
      if (this.bunnyMedia.gray8 && !this.disposed && this.exactReader === reader)
        throw new Error('蒙版帧缺失')
      return null
    }
    let grayPlane
    if (this.bunnyMedia.gray8) {
      try {
        grayPlane = await decodeMaskSample(
          videoSample,
          sourceFrameAt(this.range, timelineFrame),
          options.signal,
        )
        throwIfAborted(options.signal)
      } catch (error) {
        videoSample.close()
        throw error
      }
    }
    if (this.disposed || this.exactReader !== reader) {
      videoSample.close()
      return null
    }

    const visualFrame: VisualFrame = {
      grayPlane,
      timeRange: reader.timeRange,
      frameNumber: timelineFrame,
      videoSample,
      clockwiseRotation: this.bunnyMedia.clockwiseRotation,
    }
    this.replaceExactVisualFrame(visualFrame)
    return visualFrame
  }

  /** 按素材帧位置顺序读取临时视频帧，不写入预览视觉帧缓存。 */
  async *iterateVisualFrames(
    clipFrames: Iterable<number>,
    options: ExactReadOptions = {},
  ): AsyncGenerator<IteratedVisualFrame, void, unknown> {
    throwIfAborted(options.signal)
    if (this.disposed || !this.capabilities.visual) return

    const requestedFrames = [...clipFrames]
    await abortable(this.ensureReaders(), options.signal)
    throwIfAborted(options.signal)
    if (this.disposed) return

    const readAtTimestamps = this.videoSamplesAtTimestamps
    if (readAtTimestamps) {
      const timestamps = requestedFrames
        .map((frame) => sampleTime(frame, this.bunnyMedia.isWriterVideo))
        [Symbol.iterator]()
      const iterator = readAtTimestamps(timestamps)[Symbol.asyncIterator]()
      let index = 0

      try {
        while (true) {
          throwIfAborted(options.signal)
          const result = await abortable(iterator.next(), options.signal, (late) => {
            if (!late.done) late.value?.close()
          })
          if (result.done) {
            if (this.bunnyMedia.gray8 && index < requestedFrames.length)
              throw new Error('蒙版帧数不足')
            return
          }

          const sample = result.value
          if (options.signal?.aborted) {
            sample?.close()
            throwIfAborted(options.signal)
          }

          const clipFrame = requestedFrames[index]
          if (clipFrame === undefined) {
            sample?.close()
            return
          }

          let videoFrame: VideoFrame | null = null
          try {
            if (this.bunnyMedia.gray8) assertMaskSample(sample, clipFrame)
            videoFrame = sample?.toVideoFrame() ?? null
            yield {
              clipFrame,
              videoFrame,
              clockwiseRotation: this.bunnyMedia.clockwiseRotation,
            }
          } finally {
            videoFrame?.close()
            sample?.close()
          }
          index++
        }
      } finally {
        // 正常 return 等待关闭并传递失败。执行被中止时不等待仍在解码的样本。
        const closing = iterator.return?.()
        if (closing && options.signal?.aborted)
          void closing.catch((error) => console.warn('关闭视频样本迭代器失败', error))
        else if (closing) await abortable(closing, options.signal)
      }
      return
    }

    if (!this.videoGetSample) return

    for (const clipFrame of requestedFrames) {
      throwIfAborted(options.signal)
      const sample = await abortable(
        this.videoGetSample(sampleTime(clipFrame, this.bunnyMedia.isWriterVideo)),
        options.signal,
        (late) => late?.close(),
      )
      if (options.signal?.aborted) {
        sample?.close()
        throwIfAborted(options.signal)
      }

      let videoFrame: VideoFrame | null = null
      try {
        if (this.bunnyMedia.gray8) assertMaskSample(sample, clipFrame)
        videoFrame = sample?.toVideoFrame() ?? null
        yield {
          clipFrame,
          videoFrame,
          clockwiseRotation: this.bunnyMedia.clockwiseRotation,
        }
      } finally {
        videoFrame?.close()
        sample?.close()
      }
    }
  }

  /** 读取预览音频并按块交付给调度层。 */
  async requestAudioFrames(
    timelineFrame: number,
    onChunk: (chunk: AudioChunk) => void | Promise<void>,
    options: PreviewAudioRequestOptions = {},
  ): Promise<void> {
    throwIfAborted(options.signal)
    if (this.disposed || !this.capabilities.audio || !isFrameInRange(timelineFrame, this.range)) {
      return
    }

    const audioHeadFrame =
      options.audioHeadFrame !== undefined
        ? BigInt(Math.max(0, Math.round(options.audioHeadFrame)))
        : BigInt(Math.round(AUDIO_SCHEDULE_AHEAD * RENDERER_FPS))
    const resourceVersion = this.previewResourceVersion
    const chunks = await this.readPreviewAudioFrames(
      timelineFrame,
      audioHeadFrame,
      resourceVersion,
      options.signal,
    )
    for (const chunk of chunks) {
      if (resourceVersion !== this.previewResourceVersion) return
      throwIfAborted(options.signal)
      await onChunk(chunk)
    }
  }

  /** 等待并返回目标时间轴帧对应的全部音频块。 */
  async waitAudioFrames(
    timelineFrame: number,
    options: ExactReadOptions = {},
  ): Promise<readonly AudioChunk[]> {
    throwIfAborted(options.signal)
    if (this.disposed || !this.capabilities.audio || !isFrameInRange(timelineFrame, this.range)) {
      return []
    }

    return await this.getExactReader().readAudioFrames(timelineFrame, options.signal)
  }

  /** 更新时间范围，同时使旧预览读取器和精确读取器失效。 */
  setTimeRange(timeRange: UnifiedTimeRange): void {
    if (this.disposed) return

    this.validateTimeRange(timeRange)

    const oldExactReader = this.exactReader
    this.exactReader = null
    this.rangeVersion++
    this.range = cloneTimeRange(timeRange)
    this.previewRequestVersion++
    this.previewResourceVersion++
    this.previewTargetFrame = null
    this.previewNeedResetVideo = true
    this.previewNeedResetAudio = true
    void this.cleanupPreviewVideoIterator()
    void this.cleanupPreviewAudioIterator()
    void oldExactReader?.dispose()
    this.clearPreviewVisualFrame()
    this.clearExactVisualFrame()
  }

  /** 释放播放预览占用的样本和 iterator，保留 runtime 供 clip 重新进入缓冲窗口时复用。 */
  releasePreviewResources(options: ReleasePreviewResourcesOptions = {}): void {
    if (this.disposed) return

    // 让已经在后台运行的读取任务丢弃迟到结果，避免释放后重新写入预览缓存。
    this.previewRequestVersion++
    this.previewResourceVersion++
    this.previewTargetFrame = null
    this.previewNeedResetVideo = true
    this.previewNeedResetAudio = true

    // 暂停态定位时保留当前上屏帧：解码追上之前继续显示它，避免中间出现空帧闪黑。
    if (!options.keepVisualFrame) {
      this.clearPreviewVisualFrame()
    }

    // cleanup 方法会先同步清空 iterator 引用，再异步调用 iterator.return()。
    void this.cleanupPreviewVideoIterator()
    void this.cleanupPreviewAudioIterator()
  }

  /** 验证素材和时间轴的帧范围。 */
  private validateTimeRange(timeRange: UnifiedTimeRange): void {
    const clipStart = BigInt(timeRange.clipStartTime)
    const clipEnd = BigInt(timeRange.clipEndTime)
    const timelineStart = BigInt(timeRange.timelineStartTime)
    const timelineEnd = BigInt(timeRange.timelineEndTime)

    if (clipStart < 0n) {
      throw new Error(`clipStart 必须大于等于 0，当前值: ${clipStart}`)
    }
    if (clipEnd > this.bunnyMedia.durationN) {
      throw new Error(`clipEnd 必须小于等于 ${this.bunnyMedia.durationN}`)
    }
    if (clipEnd < clipStart) {
      throw new Error(`clipEnd (${clipEnd}) 必须大于等于 clipStart (${clipStart})`)
    }
    if (timelineEnd < timelineStart) {
      throw new Error(`timelineEnd (${timelineEnd}) 必须大于等于 timelineStart (${timelineStart})`)
    }
  }

  /** 计算素材播放速率相对时间轴播放速率的比例。 */
  getPlaybackRate(): number {
    const timelineDuration = this.range.timelineEndTime - this.range.timelineStartTime
    if (timelineDuration <= 0) return 1
    return (this.range.clipEndTime - this.range.clipStartTime) / timelineDuration
  }

  /** 创建拥有独立读取游标和缓存、共享同一 BunnyMedia 输入的 runtime clone。 */
  clone(): TimelineClipRuntime {
    return new MediaBunnyTimelineClipRuntime(this.mediaType, this.bunnyMedia, this.range)
  }

  /** 释放视觉缓存、预览读取器和固定范围的精确读取器。 */
  async dispose(): Promise<void> {
    if (this.disposePromise) return await this.disposePromise

    this.disposed = true
    this.previewRequestVersion++
    this.previewResourceVersion++
    this.clearPreviewVisualFrame()
    this.clearExactVisualFrame()
    const exactReader = this.exactReader
    this.exactReader = null
    const previewTask = this.previewTask
    this.disposePromise = (async () => {
      await Promise.all([
        this.cleanupPreviewVideoIterator(),
        this.cleanupPreviewAudioIterator(),
        exactReader?.dispose(),
      ])
      await Promise.all([
        this.previewAudioReadTail,
        previewTask?.catch(() => undefined) ?? Promise.resolve(),
      ])
    })()
    await this.disposePromise
  }

  /** 预热片段首帧；播放头已经在本片段取帧时保留现有预览目标。 */
  private async preparePreviewVideo(signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal)

    // 预览渲染已经持有或正在读取某个目标帧时，不能再用片段首帧改写目标。
    // 起播瞬间会因此把旧帧写回预览缓存，画面上表现为先跳回片段开头。
    // prepare() 只负责预热还没进入取帧流程的片段。
    if (this.previewVisualFrame || this.previewTargetFrame !== null) return

    const startFrame = this.range.timelineStartTime
    const cachedFrame = this.peekVisualFrame(startFrame, { signal })
    if (cachedFrame?.frameNumber === startFrame) return

    const previewTask = this.previewTask
    if (previewTask) await previewTask
    throwIfAborted(signal)
  }

  /** 返回当前范围绑定的精确读取器，范围变化时由 setTimeRange 替换。 */
  private getExactReader(): MediaBunnyExactReader {
    return (
      this.exactReader ??
      (this.exactReader = new MediaBunnyExactReader(this.bunnyMedia, this.range))
    )
  }
  /** 启动唯一的预览读取任务，多个目标帧请求合并到最新目标。 */
  private startPreviewTask(): void {
    if (this.previewTask || this.disposed) return

    const task = this.runPreviewTask()
    this.previewTask = task
    void task
      .catch((error) => {
        if (!this.disposed) {
          console.error('视觉帧预览读取失败', error)
        }
      })
      .finally(() => {
        if (this.previewTask === task) {
          this.previewTask = null
        }
      })
  }

  /** 先提交已经解码的样本，再把预览读取追到最新目标。 */
  private async runPreviewTask(): Promise<void> {
    while (!this.disposed) {
      const targetFrame = this.previewTargetFrame
      const requestVersion = this.previewRequestVersion
      const rangeVersion = this.rangeVersion

      if (targetFrame === null) return

      if (this.previewVisualFrame?.frameNumber === targetFrame) {
        if (requestVersion === this.previewRequestVersion) {
          this.previewTargetFrame = null
        }
        return
      }

      await this.ensureReaders()
      if (this.disposed) return

      const resourceVersion = this.previewResourceVersion
      const decoded = await this.findPreviewVideoSample()
      let grayPlane
      if (decoded && this.bunnyMedia.gray8) {
        try {
          grayPlane = await decodeMaskSample(
            decoded.videoSample,
            sourceFrameAt(this.range, decoded.frameNumber),
          )
        } catch (error) {
          decoded.videoSample.close()
          throw error
        }
      }
      if (resourceVersion !== this.previewResourceVersion) {
        decoded?.videoSample.close()
        continue
      }
      const resolvedTargetFrame = this.previewTargetFrame
      const requestChanged = requestVersion !== this.previewRequestVersion

      if (!decoded) {
        if (requestChanged) {
          continue
        }
        if (resolvedTargetFrame === targetFrame) {
          this.previewTargetFrame = null
        }
        return
      }

      if (this.disposed || rangeVersion !== this.rangeVersion || resolvedTargetFrame === null) {
        decoded.videoSample.close()
        if (this.disposed || resolvedTargetFrame === null) return
        continue
      }

      if (decoded.frameNumber > resolvedTargetFrame) {
        decoded.videoSample.close()
        await this.resetPreviewVideoIterator(BigInt(resolvedTargetFrame))
        continue
      }

      this.replacePreviewVisualFrame({
        grayPlane,
        timeRange: cloneTimeRange(this.range),
        frameNumber: decoded.frameNumber,
        videoSample: decoded.videoSample,
        clockwiseRotation: this.bunnyMedia.clockwiseRotation,
      })

      if (decoded.frameNumber === resolvedTargetFrame) {
        this.previewTargetFrame = null
        return
      }

      const latestTargetFrame = this.previewTargetFrame
      if (latestTargetFrame === null) return

      if (latestTargetFrame - decoded.frameNumber > 1) {
        await this.resetPreviewVideoIterator(BigInt(latestTargetFrame))
      }
    }
  }

  /** 从预览专用 iterator 读取一个已完成样本，并携带它的时间轴帧号。 */
  private async findPreviewVideoSample(): Promise<PreviewVideoSample | null> {
    while (!this.disposed) {
      const targetFrame = this.previewTargetFrame
      if (targetFrame === null) {
        this.previewNextVideoSample?.close()
        this.previewNextVideoSample = null
        this.previewHasNextVideoSample = false
        return null
      }

      const targetFrameN = BigInt(targetFrame)
      if (
        this.previewNeedResetVideo ||
        this.previewVideoIteratorDone ||
        !this.previewVideoIterator ||
        this.previewVideoRangeVersion !== this.rangeVersion ||
        targetFrameN < this.previewIteratorFrame ||
        targetFrameN - this.previewIteratorFrame >
          BigInt(Math.round(VIDEO_SEEK_THRESHOLD * RENDERER_FPS))
      ) {
        await this.resetPreviewVideoIterator(targetFrameN)
      }

      if (!this.previewVideoIterator) return null

      if (!this.previewHasNextVideoSample) {
        if (!(await this.advancePreviewVideoIterator())) return null
      }

      const latestTargetFrame = this.previewTargetFrame
      if (latestTargetFrame === null) {
        this.previewNextVideoSample?.close()
        this.previewNextVideoSample = null
        this.previewHasNextVideoSample = false
        return null
      }

      const latestTargetFrameN = BigInt(latestTargetFrame)
      if (this.previewIteratorFrame > latestTargetFrameN) {
        await this.resetPreviewVideoIterator(latestTargetFrameN)
        continue
      }

      const frameNumber = Number(this.previewIteratorFrame)
      const sample = this.previewNextVideoSample
      this.previewNextVideoSample = null
      this.previewHasNextVideoSample = false
      this.previewIteratorFrame++

      if (!sample && this.bunnyMedia.gray8) throw new Error('蒙版预览帧缺失')
      if (!sample) return null

      const clone = sample.clone()
      sample.close()
      return { frameNumber, videoSample: clone }
    }

    return null
  }

  /** 创建预览专用的视频 iterator，并固定创建时的时间范围。 */
  private async ensurePreviewVideoIterator(startFrame: bigint): Promise<void> {
    if (this.previewVideoIterator || !this.videoSamplesAtTimestamps || this.disposed) {
      return
    }

    const range = cloneTimeRange(this.range)
    this.previewVideoRangeVersion = this.rangeVersion
    this.previewVideoIterator = this.videoSamplesAtTimestamps(
      this.generatePreviewVideoTimestamps(startFrame, range),
    )
    this.previewIteratorFrame = startFrame
    this.previewVideoIteratorDone = false
    this.previewHasNextVideoSample = false
    await this.advancePreviewVideoIterator()
  }

  /** 生成预览 iterator 使用的素材时间戳。 */
  private *generatePreviewVideoTimestamps(
    startFrame: bigint,
    range: Readonly<UnifiedTimeRange>,
  ): Generator<number> {
    const timelineEnd = BigInt(range.timelineEndTime)
    for (let timelineFrame = startFrame; timelineFrame < timelineEnd; timelineFrame++) {
      const clipFrame = this.bunnyMedia.isWriterVideo
        ? sourceFrameAt(range, Number(timelineFrame))
        : this.getClipFrameForRange(timelineFrame, range)
      yield sampleTime(clipFrame, this.bunnyMedia.isWriterVideo)
    }
  }

  /** 从预览 iterator 预取一个样本。 */
  private async advancePreviewVideoIterator(): Promise<boolean> {
    const iterator = this.previewVideoIterator
    if (!iterator || this.previewVideoIteratorDone) return false

    const result = await iterator.next()
    if (this.disposed || this.previewVideoIterator !== iterator) {
      if (!result.done) result.value?.close()
      return false
    }
    if (result.done) {
      this.previewVideoIteratorDone = true
      this.previewNextVideoSample = null
      this.previewHasNextVideoSample = false
      return false
    }

    this.previewNextVideoSample = result.value ?? null
    this.previewHasNextVideoSample = true
    return true
  }

  /** 重置预览 iterator，供 seek 和时间范围变化使用。 */
  private async resetPreviewVideoIterator(startFrame: bigint): Promise<void> {
    const resourceVersion = this.previewResourceVersion
    this.previewNextVideoSample?.close()
    this.previewNextVideoSample = null
    this.previewHasNextVideoSample = false

    await this.cleanupPreviewVideoIterator()
    if (this.disposed || resourceVersion !== this.previewResourceVersion) return

    await this.ensurePreviewVideoIterator(startFrame)
    if (resourceVersion === this.previewResourceVersion) {
      this.previewNeedResetVideo = false
    }
  }

  /** 关闭预览 iterator 和预取样本。 */
  private async cleanupPreviewVideoIterator(): Promise<void> {
    const iterator = this.previewVideoIterator
    this.previewVideoIterator = null
    this.previewVideoIteratorDone = true
    this.previewHasNextVideoSample = false

    const nextSample = this.previewNextVideoSample
    this.previewNextVideoSample = null
    nextSample?.close()

    this.previewVideoRangeVersion = -1
    await iterator?.return()
  }

  /** 将时间轴上的帧位置映射为当前素材范围的帧位置。 */
  private getClipFrameForTimelineFrame(timeN: bigint, headFrame = 0n): number {
    return this.getClipFrameForRange(timeN, this.range, headFrame)
  }

  /** 将时间轴帧映射到指定时间范围内的素材帧位置。 */
  private getClipFrameForRange(
    timeN: bigint,
    range: Readonly<UnifiedTimeRange>,
    headFrame = 0n,
  ): number {
    const timelineDuration = range.timelineEndTime - range.timelineStartTime
    if (timelineDuration <= 0) return range.clipStartTime

    const clipDuration = range.clipEndTime - range.clipStartTime
    return (
      (Number(timeN + headFrame - BigInt(range.timelineStartTime)) / timelineDuration) *
        clipDuration +
      range.clipStartTime
    )
  }

  /** 把 MediaBunny 的异步读取入口解析为当前 runtime 可用的函数。 */
  private async ensureReaders(): Promise<void> {
    await this.bunnyMedia.ready
    if (this.disposed) return

    this.videoSamplesAtTimestamps ??= this.bunnyMedia.videoSamplesAtTimestamps()
    this.videoGetSample ??= this.bunnyMedia.videoGetSample()
    this.audioBuffers ??= this.bunnyMedia.audioBuffersFunc()
  }

  /** 读取预览音频，不经过精确读取器。 */
  private async readPreviewAudioFrames(
    timelineFrame: number,
    audioHeadFrame: bigint,
    resourceVersion: number,
    signal?: AbortSignal,
  ): Promise<readonly AudioChunk[]> {
    return await this.enqueuePreviewAudio(async () => {
      throwIfAborted(signal)
      if (resourceVersion !== this.previewResourceVersion) return []
      if (this.disposed || !isFrameInRange(timelineFrame, this.range)) return []

      await this.ensureReaders()
      if (this.disposed || resourceVersion !== this.previewResourceVersion) return []

      const audio = await this.findPreviewAudioBuffers(BigInt(timelineFrame), audioHeadFrame)
      throwIfAborted(signal)
      if (resourceVersion !== this.previewResourceVersion) return []
      return audio
    })
  }

  /** 读取预览音频 iterator，并将块时间戳映射回时间轴。 */
  private async findPreviewAudioBuffers(
    timeN: bigint,
    headFrame: bigint,
  ): Promise<WrappedAudioBuffer[]> {
    if (
      timeN < BigInt(this.range.timelineStartTime) ||
      timeN >= BigInt(this.range.timelineEndTime)
    ) {
      return []
    }
    if (!this.audioBuffers) return []

    const timelineDuration = this.range.timelineEndTime - this.range.timelineStartTime
    if (timelineDuration <= 0) return []

    const clipDuration = this.range.clipEndTime - this.range.clipStartTime
    const clipStart = this.range.clipStartTime
    const clipTimeN = this.getClipFrameForTimelineFrame(timeN, headFrame)
    const anomalyThreshold =
      ((AUDIO_ANOMALY_THRESHOLD * RENDERER_FPS) / timelineDuration) * clipDuration
    const currentTime = clipTimeN / RENDERER_FPS

    if (
      this.previewNeedResetAudio ||
      !this.previewAudioIterator ||
      this.previewAudioRangeVersion !== this.rangeVersion ||
      currentTime < this.previewAudioInTime ||
      currentTime - this.previewAudioInTime > anomalyThreshold
    ) {
      await this.resetPreviewAudioIterator(currentTime)
    }

    this.previewAudioInTime = currentTime
    const iterator = this.previewAudioIterator
    if (!iterator) return []

    const result: WrappedAudioBuffer[] = []
    while (true) {
      const resultBuffer = await iterator.next()
      if (
        this.disposed ||
        this.previewAudioIterator !== iterator ||
        this.previewAudioRangeVersion !== this.rangeVersion
      ) {
        return []
      }
      if (resultBuffer.done) {
        break
      }

      const wrappedBuffer = resultBuffer.value
      result.push(wrappedBuffer)
      if (wrappedBuffer.timestamp + wrappedBuffer.duration >= currentTime) {
        break
      }
    }

    const rate = this.getPlaybackRate()
    return result.map((wrapped) => ({
      buffer: wrapped.buffer,
      timestamp:
        (wrapped.timestamp - clipStart / RENDERER_FPS) / rate +
        this.range.timelineStartTime / RENDERER_FPS,
      duration: wrapped.duration,
    }))
  }

  /** 创建预览音频 iterator。 */
  private async ensurePreviewAudioIterator(startTime: number): Promise<void> {
    if (!this.previewAudioIterator && this.audioBuffers && !this.disposed) {
      this.previewAudioIterator = this.audioBuffers(startTime)
      this.previewAudioRangeVersion = this.rangeVersion
    }
  }

  /** Seek 预览音频到指定素材时间。 */
  private async resetPreviewAudioIterator(timestamp: number): Promise<void> {
    const resourceVersion = this.previewResourceVersion
    await this.cleanupPreviewAudioIterator()
    if (this.disposed || resourceVersion !== this.previewResourceVersion) return

    await this.ensurePreviewAudioIterator(timestamp)
    if (resourceVersion === this.previewResourceVersion) {
      this.previewNeedResetAudio = false
    }
  }

  /** 关闭预览音频 iterator。 */
  private async cleanupPreviewAudioIterator(): Promise<void> {
    const iterator = this.previewAudioIterator
    this.previewAudioIterator = null
    this.previewAudioRangeVersion = -1
    await iterator?.return()
  }

  /** 只串行化预览音频自身，避免多个调用同时推进同一个 iterator。 */
  private enqueuePreviewAudio<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.previewAudioReadTail.then(operation)
    this.previewAudioReadTail = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  /** 替换预览缓存帧，并关闭不再使用的旧 VideoSample。 */
  private replacePreviewVisualFrame(frame: VisualFrame): void {
    this.clearPreviewVisualFrame()
    this.previewVisualFrame = frame
  }

  /** 关闭当前预览缓存帧并清空缓存引用。 */
  private clearPreviewVisualFrame(): void {
    this.previewVisualFrame?.videoSample?.close()
    this.previewVisualFrame = null
  }

  /** 替换精确读取缓存帧，并关闭不再使用的旧 VideoSample。 */
  private replaceExactVisualFrame(frame: VisualFrame): void {
    this.clearExactVisualFrame()
    this.exactVisualFrame = frame
  }

  /** 关闭当前精确读取缓存帧并清空引用。 */
  private clearExactVisualFrame(): void {
    this.exactVisualFrame?.videoSample?.close()
    this.exactVisualFrame = null
  }
}

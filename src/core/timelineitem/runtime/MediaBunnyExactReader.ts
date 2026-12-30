import { abortable } from '@/core/utils/abortable'
import { sampleTime, sourceFrameAt } from '@/core/segmentation/frames'
import { AUDIO_ANOMALY_THRESHOLD, RENDERER_FPS } from '@/core/mediabunny/constant'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import type { VideoSample, WrappedAudioBuffer } from 'mediabunny'
import type { UnifiedTimeRange } from '@/core/types/timeRange'

type VideoSampleGetter = (timestamp: number) => Promise<VideoSample | null>
type AudioBuffers = (
  startTimestamp?: number,
  endTimestamp?: number,
) => AsyncGenerator<WrappedAudioBuffer, void, unknown>

function cloneTimeRange(timeRange: Readonly<UnifiedTimeRange>): Readonly<UnifiedTimeRange> {
  return Object.freeze({
    timelineStartTime: timeRange.timelineStartTime,
    timelineEndTime: timeRange.timelineEndTime,
    clipStartTime: timeRange.clipStartTime,
    clipEndTime: timeRange.clipEndTime,
  })
}

function isFrameInRange(frame: number, timeRange: Readonly<UnifiedTimeRange>): boolean {
  return frame >= timeRange.timelineStartTime && frame < timeRange.timelineEndTime
}

function throwIfAborted(signal?: AbortSignal): void {
  signal?.throwIfAborted()
}

/** 使用固定时间范围执行导出、截帧和其他精确读取。 */
export class MediaBunnyExactReader {
  readonly timeRange: Readonly<UnifiedTimeRange>

  private readonly bunnyMedia: BunnyMedia
  private videoGetSample: VideoSampleGetter | null = null
  private audioBuffers: AudioBuffers | null = null
  private audioIterator: AsyncGenerator<WrappedAudioBuffer, void, unknown> | null = null
  private audioInTime = 0
  private disposed = false
  private disposePromise: Promise<void> | null = null

  constructor(bunnyMedia: BunnyMedia, timeRange: Readonly<UnifiedTimeRange>) {
    this.bunnyMedia = bunnyMedia
    this.timeRange = cloneTimeRange(timeRange)
  }

  /** 读取固定范围内的精确视频样本。 */
  async readVisualFrame(timelineFrame: number, signal?: AbortSignal): Promise<VideoSample | null> {
    throwIfAborted(signal)
    if (this.disposed || !isFrameInRange(timelineFrame, this.timeRange)) return null

    await abortable(this.ensureReaders(), signal)
    throwIfAborted(signal)
    if (this.disposed || !this.videoGetSample) return null

    const clipFrame = this.bunnyMedia.isWriterVideo
      ? sourceFrameAt(this.timeRange, timelineFrame)
      : this.getClipFrameForTimelineFrame(BigInt(timelineFrame))
    const sample = await abortable(
      this.videoGetSample(sampleTime(clipFrame, this.bunnyMedia.isWriterVideo)),
      signal,
      (late) => late?.close(),
    )
    if (signal?.aborted || this.disposed) {
      sample?.close()
      throwIfAborted(signal)
      return null
    }

    return sample
  }

  /** 读取固定范围内的精确音频块。 */
  async readAudioFrames(
    timelineFrame: number,
    signal?: AbortSignal,
  ): Promise<readonly WrappedAudioBuffer[]> {
    throwIfAborted(signal)
    if (this.disposed || !isFrameInRange(timelineFrame, this.timeRange)) return []

    await this.ensureReaders()
    throwIfAborted(signal)
    if (this.disposed || !this.audioBuffers) return []

    const timelineDuration = this.timeRange.timelineEndTime - this.timeRange.timelineStartTime
    if (timelineDuration <= 0) return []

    const clipDuration = this.timeRange.clipEndTime - this.timeRange.clipStartTime
    const clipStart = this.timeRange.clipStartTime
    const clipTimeN = this.getClipFrameForTimelineFrame(BigInt(timelineFrame))
    const currentTime = clipTimeN / RENDERER_FPS
    const anomalyThreshold =
      ((AUDIO_ANOMALY_THRESHOLD * RENDERER_FPS) / timelineDuration) * clipDuration

    if (
      !this.audioIterator ||
      currentTime < this.audioInTime ||
      currentTime - this.audioInTime > anomalyThreshold
    ) {
      await this.resetAudioIterator(currentTime)
    }

    this.audioInTime = currentTime
    const iterator = this.audioIterator
    if (!iterator) return []

    const result: WrappedAudioBuffer[] = []
    while (true) {
      throwIfAborted(signal)
      const resultBuffer = await iterator.next()
      if (this.disposed || this.audioIterator !== iterator) {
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
        this.timeRange.timelineStartTime / RENDERER_FPS,
      duration: wrapped.duration,
    }))
  }

  /** 释放 reader 自己持有的 iterator。 */
  async dispose(): Promise<void> {
    if (this.disposePromise) return await this.disposePromise

    this.disposed = true
    const iterator = this.audioIterator
    this.audioIterator = null
    this.disposePromise = iterator?.return().then(() => undefined) ?? Promise.resolve()
    await this.disposePromise
  }

  private async ensureReaders(): Promise<void> {
    await this.bunnyMedia.ready
    if (this.disposed) return

    this.videoGetSample ??= this.bunnyMedia.videoGetSample()
    this.audioBuffers ??= this.bunnyMedia.audioBuffersFunc()
  }

  private getClipFrameForTimelineFrame(timeN: bigint): number {
    const timelineDuration = this.timeRange.timelineEndTime - this.timeRange.timelineStartTime
    if (timelineDuration <= 0) return this.timeRange.clipStartTime

    const clipDuration = this.timeRange.clipEndTime - this.timeRange.clipStartTime
    return (
      (Number(timeN - BigInt(this.timeRange.timelineStartTime)) / timelineDuration) * clipDuration +
      this.timeRange.clipStartTime
    )
  }

  private getPlaybackRate(): number {
    const timelineDuration = this.timeRange.timelineEndTime - this.timeRange.timelineStartTime
    if (timelineDuration <= 0) return 1
    return (this.timeRange.clipEndTime - this.timeRange.clipStartTime) / timelineDuration
  }

  private async resetAudioIterator(timestamp: number): Promise<void> {
    await this.audioIterator?.return()
    this.audioIterator = null
    if (!this.disposed && this.audioBuffers) {
      this.audioIterator = this.audioBuffers(timestamp)
    }
  }
}

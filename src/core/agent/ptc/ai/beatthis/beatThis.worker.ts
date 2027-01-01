import { reportProgress, serveTask } from '../runtime/serve'
import { alignedSamples, readMono, StreamingLinearResampler } from '../audioSamples'
import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import type { OnnxModelLoadProgress } from '../onnx'
import { StreamingLogMel } from './audioPreprocess'
import { loadBeatThisRunner } from './modelRunner'
import {
  BeatAudioGaps,
  mapMarksToSource,
  collectChunkPeaks,
  postprocessBeatFrames,
} from './postprocess'
import {
  BEAT_THIS_BORDER_SIZE,
  BEAT_THIS_CHUNK_SIZE,
  BEAT_THIS_CHUNK_STEP,
  BEAT_THIS_MEL_BINS,
  BEAT_THIS_SAMPLE_RATE,
  type BeatDetectionMessage,
  type SourceBeat,
  type BeatThisProgressEvent,
} from './types'

const MODEL_LOADING_PROGRESS_END = 20
const FEATURE_PROGRESS_END = 80
const INFERENCE_PROGRESS_END = 95

class FeatureFrameStore {
  private activeFrames: Float32Array[] = []
  private activeStartFrame = 0
  private tailFrames: Float32Array[] = []
  private _frameCount = 0

  get frameCount(): number {
    return this._frameCount
  }

  append(feature: Float32Array): void {
    this.activeFrames.push(feature)
    this.tailFrames.push(feature)
    if (this.tailFrames.length > BEAT_THIS_CHUNK_SIZE) {
      this.tailFrames.splice(0, this.tailFrames.length - BEAT_THIS_CHUNK_SIZE)
    }
    this._frameCount += 1
  }

  discardBefore(frame: number): void {
    const count = Math.max(0, Math.min(frame - this.activeStartFrame, this.activeFrames.length))
    if (count > 0) {
      this.activeFrames.splice(0, count)
      this.activeStartFrame += count
    }
  }

  createModelInput(startFrame: number, frameCount: number): Float32Array {
    const input = new Float32Array(frameCount * BEAT_THIS_MEL_BINS)
    for (let offset = 0; offset < frameCount; offset++) {
      const frame = startFrame + offset
      if (frame < 0 || frame >= this._frameCount) {
        continue
      }

      const feature = this.get(frame)
      if (!feature) {
        throw new Error(`节拍特征窗口缺失: ${frame}`)
      }
      input.set(feature, offset * BEAT_THIS_MEL_BINS)
    }
    return input
  }

  private get(frame: number): Float32Array | undefined {
    const activeIndex = frame - this.activeStartFrame
    if (activeIndex >= 0 && activeIndex < this.activeFrames.length) {
      return this.activeFrames[activeIndex]
    }

    const tailStartFrame = this._frameCount - this.tailFrames.length
    const tailIndex = frame - tailStartFrame
    return tailIndex >= 0 && tailIndex < this.tailFrames.length
      ? this.tailFrames[tailIndex]
      : undefined
  }
}

function modelProgress(progress: OnnxModelLoadProgress): BeatThisProgressEvent {
  let current = 0
  let stage: BeatThisProgressEvent['stage'] = 'loading-model'

  switch (progress.stage) {
    case 'checking-cache':
      current = 2
      stage = 'checking-cache'
      break
    case 'loading-from-cache':
      current = 8
      stage = 'loading-from-cache'
      break
    case 'downloading-model':
      current = Math.round((progress.progress ?? 0) * 14) + 4
      stage = 'downloading-model'
      break
    case 'initializing-session':
      current = 18
      stage = 'initializing-model'
      break
    case 'ready':
      current = MODEL_LOADING_PROGRESS_END
      stage = 'model-ready'
      break
  }

  return {
    current,
    total: 100,
    stage,
    progress: progress.progress,
    loadedBytes: progress.loadedBytes,
    totalBytes: progress.totalBytes,
  }
}

async function detect(message: BeatDetectionMessage): Promise<SourceBeat[]> {
  const { file, sourceRange } = message
  const sourceStartSeconds = sourceRange.start / RENDERER_FPS
  const sourceEndSeconds = sourceRange.stop / RENDERER_FPS
  const sourceDurationSeconds = sourceEndSeconds - sourceStartSeconds

  if (sourceDurationSeconds <= 0) {
    throw new Error('片段音频区间无效')
  }

  let last: BeatThisProgressEvent | undefined
  function postProgress(event: BeatThisProgressEvent) {
    // 缓存损坏后下载和分片重试都可能从较小的进度重新开始。
    event.current = Math.max(last?.current ?? 0, event.current)
    if (last?.current === event.current && last.stage === event.stage) return
    last = event
    reportProgress(event)
  }
  function audioProgress(
    stage: 'decoding-audio' | 'extracting-features' | 'detecting-beats',
    elapsed: number,
  ) {
    const seconds = Math.min(sourceDurationSeconds, elapsed)
    postProgress({
      current: Math.round(
        MODEL_LOADING_PROGRESS_END +
          (seconds / sourceDurationSeconds) * (FEATURE_PROGRESS_END - MODEL_LOADING_PROGRESS_END),
      ),
      total: 100,
      stage,
      audioCurrentSeconds: seconds,
      audioTotalSeconds: sourceDurationSeconds,
    })
  }

  postProgress({ current: 0, total: 100, stage: 'loading-model' })
  const runner = await loadBeatThisRunner({
    onProgress: (progress) => postProgress(modelProgress(progress)),
  })
  try {
    const featureStore = new FeatureFrameStore()
    const beatPeakFrames: number[] = []
    const downbeatPeakFrames: number[] = []
    let nextPermanentChunkStart = -BEAT_THIS_BORDER_SIZE
    let permanentEndFrame = 0

    const runChunk = async (
      startFrame: number,
      inputFrameCount: number,
      firstFrameToKeep: number,
    ): Promise<void> => {
      const output = await runner.run(
        featureStore.createModelInput(startFrame, inputFrameCount),
        inputFrameCount,
      )
      const totalFrames = featureStore.frameCount
      beatPeakFrames.push(
        ...collectChunkPeaks(output.beat, startFrame, firstFrameToKeep, totalFrames),
      )
      downbeatPeakFrames.push(
        ...collectChunkPeaks(output.downbeat, startFrame, firstFrameToKeep, totalFrames),
      )
    }

    const runPermanentChunks = async (elapsed: number): Promise<void> => {
      while (featureStore.frameCount >= nextPermanentChunkStart + BEAT_THIS_CHUNK_SIZE) {
        await runChunk(nextPermanentChunkStart, BEAT_THIS_CHUNK_SIZE, permanentEndFrame)
        permanentEndFrame = nextPermanentChunkStart + BEAT_THIS_CHUNK_SIZE - BEAT_THIS_BORDER_SIZE
        nextPermanentChunkStart += BEAT_THIS_CHUNK_STEP
        featureStore.discardBefore(nextPermanentChunkStart)
        audioProgress('detecting-beats', elapsed)
      }
    }

    const bunnyMedia = new BunnyMedia(file)
    try {
      await bunnyMedia.ready

      const audioInfo = bunnyMedia.getAudioTrackInfo()
      const audioSamples = bunnyMedia.audioSamplesFunc()
      if (!audioInfo || !audioSamples) {
        throw new Error('当前媒体没有可解码的音频轨道')
      }

      const logMel = new StreamingLogMel((feature) => featureStore.append(feature))
      const resampler = new StreamingLinearResampler(audioInfo.sampleRate, BEAT_THIS_SAMPLE_RATE)
      const consumeResampledAudio = (samples: Float32Array) => logMel.push(samples)

      audioProgress('decoding-audio', 0)

      const gaps = new BeatAudioGaps(audioInfo.sampleRate)
      const samples = audioSamples(sourceStartSeconds, sourceEndSeconds)
      for await (const block of alignedSamples(
        samples,
        audioInfo.sampleRate,
        sourceStartSeconds,
        sourceEndSeconds,
      )) {
        gaps.append(block.frameCount, block.sample !== null)
        resampler.push(readMono(block), consumeResampledAudio)
        await runPermanentChunks(block.elapsed)
        audioProgress('extracting-features', block.elapsed)
      }

      resampler.finish(consumeResampledAudio)
      logMel.finish()
      await runPermanentChunks(sourceDurationSeconds)

      const totalFrames = featureStore.frameCount
      if (totalFrames === 0) {
        postProgress({ current: 100, total: 100, stage: 'finalizing-beats' })
        return []
      }

      postProgress({ current: INFERENCE_PROGRESS_END, total: 100, stage: 'finalizing-beats' })
      const finalStartFrame =
        totalFrames > BEAT_THIS_CHUNK_STEP
          ? totalFrames - (BEAT_THIS_CHUNK_SIZE - BEAT_THIS_BORDER_SIZE)
          : -BEAT_THIS_BORDER_SIZE
      const finalInputFrameCount =
        totalFrames > BEAT_THIS_CHUNK_STEP
          ? BEAT_THIS_CHUNK_SIZE
          : totalFrames + BEAT_THIS_BORDER_SIZE * 2
      await runChunk(finalStartFrame, finalInputFrameCount, permanentEndFrame)

      const rawBeats = postprocessBeatFrames(beatPeakFrames, downbeatPeakFrames)
      const result = gaps.filter(mapMarksToSource(rawBeats, sourceRange), sourceRange.start)
      postProgress({ current: 100, total: 100, stage: 'finalizing-beats' })
      return result
    } finally {
      await bunnyMedia.dispose()
    }
  } finally {
    await runner.release()
  }
}

serveTask(detect)

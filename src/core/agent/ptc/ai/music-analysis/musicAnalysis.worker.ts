import { reportProgress, serveTask } from '../runtime/serve'
import { decodeStereo } from './audio'
import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import type { OnnxModelLoadProgress } from '../onnx'
import { MUSIC_ANALYSIS_HARMONIX_MODEL_IDS, loadDemucsRunner, runHarmonixFold } from './modelRunner'
import { WasmDspEngine, featureShape } from './dsp'
import { analyzeLogits } from './postprocess'
import {
  MUSIC_ANALYSIS_MAX_DURATION_SECONDS,
  MUSIC_ANALYSIS_MIN_DURATION_SECONDS,
  MUSIC_ANALYSIS_SAMPLE_RATE,
  supportsMusicDuration,
  type MusicAnalysisStartMessage,
  type MusicAnalysisProgressEvent,
  type MusicAnalysisResult,
  type MusicAnalysisStage,
} from './types'

// 单任务 Worker，按宿主显示的整数进度去重。跨阶段即使百分比相同也发送。
let lastStage: MusicAnalysisStage | undefined
let lastPercent = -1
function postProgress(
  stage: MusicAnalysisStage,
  progress: number,
  detail: string | (() => string),
): void {
  progress = Math.max(0, Math.min(1, progress))
  const percent = Math.round(progress * 100)
  if (stage === lastStage && percent <= lastPercent) return
  lastStage = stage
  lastPercent = percent
  const event: MusicAnalysisProgressEvent = {
    stage,
    progress,
    detail: typeof detail === 'string' ? detail : detail(),
  }
  reportProgress(event)
}

function reportModelLoadProgress(
  progress: OnnxModelLoadProgress,
  stage: MusicAnalysisStage,
  progressStart: number,
  progressEnd: number,
  label: string,
): void {
  const range = progressEnd - progressStart
  if (progress.stage === 'checking-cache') {
    postProgress(stage, progressStart, `检查${label}模型缓存`)
  } else if (progress.stage === 'loading-from-cache') {
    postProgress(stage, progressStart + range * 0.1, `从浏览器缓存加载${label}模型`)
  } else if (progress.stage === 'downloading-model') {
    const percent = Math.round((progress.progress ?? 0) * 100)
    postProgress(
      stage,
      progressStart + range * (progress.progress ?? 0),
      `下载${label}模型 ${percent}%`,
    )
  } else if (progress.stage === 'initializing-session') {
    postProgress(stage, progressEnd, `初始化${label}模型`)
  }
}

async function prepareDsp(media: BunnyMedia, expectedDurationSeconds: number, fileName: string) {
  await media.ready
  const duration = media.duration
  if (!supportsMusicDuration(duration)) {
    throw new Error(
      `音乐结构分析仅支持 ${MUSIC_ANALYSIS_MIN_DURATION_SECONDS}-${MUSIC_ANALYSIS_MAX_DURATION_SECONDS} 秒音频`,
    )
  }
  if (
    Math.round(duration * MUSIC_ANALYSIS_SAMPLE_RATE) !==
    Math.round(expectedDurationSeconds * MUSIC_ANALYSIS_SAMPLE_RATE)
  ) {
    throw new Error('素材时长与已就绪媒体信息不一致，请重新导入后再试')
  }

  const audioInfo = media.getAudioTrackInfo()
  const audioSamples = media.audioSamplesFunc()
  if (!audioInfo || !audioSamples) {
    throw new Error('当前素材没有可解码的音频轨道')
  }

  postProgress('decoding-audio', 0.07, `解码音频: ${fileName}`)
  const dsp = await WasmDspEngine.create(
    Math.round(duration * MUSIC_ANALYSIS_SAMPLE_RATE),
    (channels) =>
      decodeStereo(
        audioSamples(0, duration),
        audioInfo.sampleRate,
        duration,
        channels,
        (progress) =>
          postProgress(
            'decoding-audio',
            0.07 + progress * 0.08,
            () => '解码音频 ' + Math.round(progress * 100) + '%',
          ),
      ),
  )
  return { dsp, duration }
}

function accumulate(total: Float32Array | undefined, values: Float32Array): Float32Array {
  if (!total) return new Float32Array(values)
  if (total.length !== values.length) throw new Error('Harmonix folds 输出形状不一致')
  for (let index = 0; index < total.length; index += 1) {
    total[index] = Math.fround(total[index]! + values[index]!)
  }
  return total
}

function divideInPlace(values: Float32Array, divisor: number): void {
  for (let index = 0; index < values.length; index += 1) {
    values[index] = Math.fround(values[index]! / divisor)
  }
}

async function analyze(file: File, expectedDurationSeconds: number): Promise<MusicAnalysisResult> {
  postProgress('checking-model-cache', 0, '准备本地音乐结构分析')
  const media = new BunnyMedia(file)
  let prepared: Awaited<ReturnType<typeof prepareDsp>> | undefined
  try {
    try {
      prepared = await prepareDsp(media, expectedDurationSeconds, file.name)
    } finally {
      await media.dispose()
    }
    const { dsp, duration } = prepared
    const demucs = await loadDemucsRunner({
      onProgress: (progress) =>
        reportModelLoadProgress(progress, 'separating-stems', 0.15, 0.18, 'HTDemucs'),
    })
    try {
      for (let index = 0; index < dsp.segmentCount; index += 1) {
        postProgress(
          'separating-stems',
          0.15 + (index / dsp.segmentCount) * 0.6,
          `分离音轨 ${index + 1}/${dsp.segmentCount}`,
        )
        const segment = dsp.prepareSegment(index)
        const outputs = await demucs.run(segment.mix, segment.stft)
        dsp.combineSegment(
          segment.offset,
          segment.currentLength,
          outputs.complexStems,
          outputs.timeStems,
        )
      }
    } finally {
      await demucs.release()
    }

    postProgress('extracting-features', 0.76, '提取 Harmonix 频谱特征')
    const features = dsp.extractFeatures()
    const frames = featureShape(dsp.length)[2]

    let beatSum: Float32Array | undefined
    let downbeatSum: Float32Array | undefined
    let sectionSum: Float32Array | undefined
    let functionSum: Float32Array | undefined
    for (let index = 0; index < MUSIC_ANALYSIS_HARMONIX_MODEL_IDS.length; index += 1) {
      const modelId = MUSIC_ANALYSIS_HARMONIX_MODEL_IDS[index]!
      postProgress(
        'running-ensemble',
        0.8 + (index / MUSIC_ANALYSIS_HARMONIX_MODEL_IDS.length) * 0.16,
        `运行 Harmonix fold ${index + 1}/${MUSIC_ANALYSIS_HARMONIX_MODEL_IDS.length}`,
      )
      const outputs = await runHarmonixFold(modelId, features, frames, {
        onProgress: (progress) =>
          reportModelLoadProgress(
            progress,
            'running-ensemble',
            0.8 + (index / MUSIC_ANALYSIS_HARMONIX_MODEL_IDS.length) * 0.16,
            0.8 + ((index + 1) / MUSIC_ANALYSIS_HARMONIX_MODEL_IDS.length) * 0.16,
            `Harmonix fold ${index + 1}`,
          ),
      })
      beatSum = accumulate(beatSum, outputs.beat)
      downbeatSum = accumulate(downbeatSum, outputs.downbeat)
      sectionSum = accumulate(sectionSum, outputs.section)
      functionSum = accumulate(functionSum, outputs.function)
    }
    if (!beatSum || !downbeatSum || !sectionSum || !functionSum) {
      throw new Error('音乐结构模型未产生有效输出')
    }

    divideInPlace(beatSum, MUSIC_ANALYSIS_HARMONIX_MODEL_IDS.length)
    divideInPlace(downbeatSum, MUSIC_ANALYSIS_HARMONIX_MODEL_IDS.length)
    divideInPlace(sectionSum, MUSIC_ANALYSIS_HARMONIX_MODEL_IDS.length)
    divideInPlace(functionSum, MUSIC_ANALYSIS_HARMONIX_MODEL_IDS.length)
    postProgress('decoding-structure', 0.98, '解码节拍、强拍和音乐段落')
    const acousticEvents = dsp.detectAcousticEvents()
    postProgress('detecting-acoustics', 0.99, `检测声学事件 (${acousticEvents.length})`)
    const result = analyzeLogits(
      beatSum,
      downbeatSum,
      sectionSum,
      functionSum,
      duration,
      (activations) => dsp.decodeDownbeats(activations),
      acousticEvents,
    )
    postProgress('building-anchors', 1, `已整理 ${result.editingAnchors.length} 个剪辑锚点`)
    return result
  } finally {
    prepared?.dsp.dispose()
  }
}

serveTask(({ file, expectedDurationSeconds }: MusicAnalysisStartMessage) =>
  analyze(file, expectedDurationSeconds),
)

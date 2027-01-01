import { reportProgress, serveTask } from '../../runtime/serve'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import { sceneFrames } from '../frames'
import { loadTransNetV2Runner } from './modelRunner'
import { TransNetV2Preprocessor, createTransNetV2Window } from './preprocessing'
import { probabilitiesToTimelineCutFrames } from './cutPostprocess'
import {
  TRANSNETV2_INPUT_CHANNELS,
  TRANSNETV2_INPUT_HEIGHT,
  TRANSNETV2_INPUT_WIDTH,
  TRANSNETV2_WINDOW_SIZE,
} from './types'
import type { OnnxModelLoadProgress } from '@/core/agent/ptc/ai/onnx'

const MODEL_LOADING_PROGRESS_END = 20
const FRAME_ANALYSIS_PROGRESS_END = 95
const POSTPROCESS_PROGRESS = 98

function progress(current: number) {
  reportProgress({ current, total: 100 })
}

function mapFrameAnalysisProgress(currentFrame: number, totalFrames: number): number {
  const normalized = totalFrames > 0 ? currentFrame / totalFrames : 0
  return Math.round(
    MODEL_LOADING_PROGRESS_END +
      normalized * (FRAME_ANALYSIS_PROGRESS_END - MODEL_LOADING_PROGRESS_END),
  )
}

function reportModelLoadProgress(event: OnnxModelLoadProgress) {
  switch (event.stage) {
    case 'checking-cache':
      return progress(2)
    case 'loading-from-cache':
      return progress(8)
    case 'downloading-model':
      return progress(Math.round((event.progress ?? 0) * (MODEL_LOADING_PROGRESS_END - 4)) + 4)
    case 'initializing-session':
      return progress(18)
    case 'ready':
      return progress(MODEL_LOADING_PROGRESS_END)
  }
}

async function detect({
  file,
  timeRange,
}: {
  file: File
  timeRange: UnifiedTimeRange
}): Promise<number[]> {
  const startFrame = timeRange.timelineStartTime
  const totalFrames = timeRange.timelineEndTime - startFrame

  if (totalFrames <= 1) {
    return []
  }

  progress(0)
  const runner = await loadTransNetV2Runner({ onProgress: reportModelLoadProgress })
  const preprocessor = new TransNetV2Preprocessor()
  const probabilities: number[] = []
  const pendingFrames: Float32Array[] = []
  const emptyFramePixels = new Float32Array(
    TRANSNETV2_INPUT_WIDTH * TRANSNETV2_INPUT_HEIGHT * TRANSNETV2_INPUT_CHANNELS,
  )
  let lastFramePixels: Float32Array | null = null

  async function runPendingWindow() {
    const { data, validFrameCount } = createTransNetV2Window(pendingFrames)
    const output = await runner.run(data)
    probabilities.push(...output.subarray(0, validFrameCount))
    pendingFrames.length = 0
  }

  for await (const { index, frame, rotation } of sceneFrames(file, timeRange)) {
    const frameOffset = index - timeRange.timelineStartTime
    if (frame) lastFramePixels = preprocessor.preprocessFrame(frame, rotation)
    pendingFrames.push(lastFramePixels ?? emptyFramePixels)
    if (pendingFrames.length === TRANSNETV2_WINDOW_SIZE) {
      progress(mapFrameAnalysisProgress(frameOffset + 1, totalFrames))
      await runPendingWindow()
    }

    if (frameOffset % 30 === 0) progress(mapFrameAnalysisProgress(frameOffset, totalFrames))
  }

  if (pendingFrames.length > 0) {
    progress(FRAME_ANALYSIS_PROGRESS_END)
    await runPendingWindow()
  }

  progress(POSTPROCESS_PROGRESS)
  return probabilitiesToTimelineCutFrames(probabilities, {
    startFrame,
    totalFrames: probabilities.length,
  })
}

serveTask(detect)

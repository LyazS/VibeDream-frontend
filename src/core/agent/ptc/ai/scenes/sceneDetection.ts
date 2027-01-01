import type { UnifiedTimeRange } from '@/core/types/timeRange'
import { runSceneDetector } from './client'
import type { ProgressCounts } from '../runtime/progress'

interface SceneDetectionOptions {
  signal: AbortSignal
  assertActive: () => void
  onProgress?: (event: ProgressCounts) => void
  onFallback?: () => void
}

/** 只检测片段内部的时间轴绝对帧，是否切分由调用方决定。 */
export async function detectSceneCuts(
  range: UnifiedTimeRange,
  file: File,
  options: SceneDetectionOptions,
): Promise<number[]> {
  const { onFallback, ...job } = options
  const { signal, assertActive } = job
  signal.throwIfAborted()
  assertActive()
  let boundaries: number[]
  try {
    boundaries = await runSceneDetector(range, file, job)
  } catch (error) {
    signal.throwIfAborted()
    assertActive()
    if (error instanceof Error && error.name === 'AbortError') throw error
    console.warn('TransNetV2 智能分镜不可用，回退到快速检测', error)
    onFallback?.()
    boundaries = await runSceneDetector(range, file, job, true)
  }
  signal.throwIfAborted()
  assertActive()
  return [...new Set(boundaries)]
    .filter((frame) => frame > range.timelineStartTime && frame < range.timelineEndTime)
    .sort((a, b) => a - b)
}

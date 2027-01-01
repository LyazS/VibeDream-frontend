import type { UnifiedTimeRange } from '@/core/types/timeRange'
import { frame } from '../../shared/frames'
import { validCounts, type ProgressCounts } from '../runtime/progress'
import { runTask } from '../runtime/task'
import FastWorker from './fast.worker.ts?worker'
import type { AnalysisOptions } from '../runtime/worker'
import TransNetV2Worker from './transnetv2/transnetv2.worker.ts?worker'

export async function runSceneDetector(
  range: UnifiedTimeRange,
  file: File,
  options: AnalysisOptions<ProgressCounts>,
  fast = false,
) {
  options.signal?.throwIfAborted()
  const { timelineStartTime, timelineEndTime, clipStartTime, clipEndTime } = range
  if (
    ![timelineStartTime, timelineEndTime, clipStartTime, clipEndTime].every(frame) ||
    timelineStartTime >= timelineEndTime ||
    clipStartTime >= clipEndTime
  )
    throw new RangeError('分镜帧范围无效')
  if (typeof VideoFrame === 'undefined') throw new Error('当前浏览器不支持 VideoFrame')
  return runTask(
    () => (fast ? new FastWorker() : new TransNetV2Worker()),
    { file, timeRange: { ...range } },
    {
      ...options,
      validProgress: validCounts,
      valid: (cuts: number[]) => Array.isArray(cuts) && cuts.every(frame),
    },
  )
}

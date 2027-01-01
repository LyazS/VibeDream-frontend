import { validCounts } from '../runtime/progress'
import { runTask } from '../runtime/task'
import type { AnalysisOptions } from '../runtime/worker'
import type { BeatDetectionMessage, SourceBeat, BeatThisProgressEvent } from './types'
import BeatThisWorker from './beatThis.worker.ts?worker'

export async function detectBeatThis(
  sourceRange: BeatDetectionMessage['sourceRange'],
  file: File,
  options: AnalysisOptions<BeatThisProgressEvent> = {},
): Promise<SourceBeat[]> {
  options.signal?.throwIfAborted()
  if (typeof AudioData === 'undefined') throw new Error('当前浏览器不支持 AudioData')
  return runTask(() => new BeatThisWorker(), { file, sourceRange } satisfies BeatDetectionMessage, {
    ...options,
    validProgress: validCounts,
    valid: (beats: SourceBeat[]) =>
      Array.isArray(beats) &&
      beats.every(
        ({ sourceFrame, beat }, i) =>
          Number.isSafeInteger(sourceFrame) &&
          sourceFrame >= sourceRange.start &&
          sourceFrame < sourceRange.stop &&
          (!i || sourceFrame > beats[i - 1]!.sourceFrame) &&
          [1, 2, 3, 4].includes(beat),
      ),
  })
}

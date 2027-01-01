import { validFraction } from '../runtime/progress'
import { MUSIC_ANALYSIS_SAMPLE_RATE } from './types'
import { runTask } from '../runtime/task'
import type { AnalysisOptions } from '../runtime/worker'
import MusicAnalysisWorker from './musicAnalysis.worker.ts?worker'
import type {
  MusicAnalysisProgressEvent,
  MusicAnalysisResult,
  MusicAnalysisStartMessage,
} from './types'

export function analyzeMusicStructure(
  file: File,
  expectedDurationSeconds: number,
  options: AnalysisOptions<MusicAnalysisProgressEvent> = {},
): Promise<MusicAnalysisResult> {
  return runTask(
    () => new MusicAnalysisWorker(),
    { file, expectedDurationSeconds } satisfies MusicAnalysisStartMessage,
    {
      ...options,
      validProgress: (event: MusicAnalysisProgressEvent) => validFraction(event?.progress),
      valid: (value: MusicAnalysisResult) =>
        value?.input?.sampleRate === MUSIC_ANALYSIS_SAMPLE_RATE &&
        Number.isFinite(value.input.durationSeconds) &&
        (value.bpm === null || Number.isFinite(value.bpm)) &&
        Number.isFinite(value.meter) &&
        [value.beats, value.downbeats, value.beatPositions].every(
          (values) => Array.isArray(values) && values.every(Number.isFinite),
        ) &&
        Array.isArray(value.segments) &&
        value.segments.every(
          ({ start, end, label }) =>
            Number.isFinite(start) &&
            Number.isFinite(end) &&
            start >= 0 &&
            end >= start &&
            end <= value.input.durationSeconds &&
            typeof label === 'string',
        ) &&
        Array.isArray(value.editingAnchors) &&
        value.editingAnchors.every(
          ({ id, time, eventLabel, strength, roles }) =>
            typeof id === 'string' &&
            Number.isFinite(time) &&
            time >= 0 &&
            time <= value.input.durationSeconds &&
            typeof eventLabel === 'string' &&
            Number.isFinite(strength) &&
            Array.isArray(roles) &&
            roles.every((role) => typeof role === 'string'),
        ),
    },
  )
}

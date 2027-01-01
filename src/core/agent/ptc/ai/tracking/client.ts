import { runTask } from '../runtime/task'
import type { AnalysisOptions } from '../runtime/worker'
import { validPercent } from '../runtime/progress'
import TrackingWorker from './tracking.worker.ts?worker'
import type { TrackingJob } from './workerProtocol'
import type { SubjectSample } from './track'

export function runSubjectJob(job: TrackingJob, options: AnalysisOptions<number> = {}) {
  return runTask(() => new TrackingWorker(), job, {
    ...options,
    validProgress: validPercent,
    valid: (rows: SubjectSample[]) =>
      Array.isArray(rows) &&
      rows.length > 0 &&
      rows[job.pivot - rows[0]!.frame]?.score === 1 &&
      rows.every(
        ({ frame, box, score }, i) =>
          Number.isSafeInteger(frame) &&
          frame >= job.span.start &&
          frame < job.span.end &&
          (!i || frame === rows[i - 1]!.frame + 1) &&
          Number.isFinite(score) &&
          Array.isArray(box) &&
          box.length === 4 &&
          box.every(Number.isFinite) &&
          box[2] > 0 &&
          box[3] > 0,
      ),
  })
}

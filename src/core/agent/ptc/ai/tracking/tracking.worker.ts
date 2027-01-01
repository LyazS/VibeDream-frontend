import { reportProgress, serveTask } from '../runtime/serve'
import { analyzeTracking } from './analyze'
import type { TrackingJob } from './workerProtocol'

serveTask((job: TrackingJob) => analyzeTracking(job, reportProgress))

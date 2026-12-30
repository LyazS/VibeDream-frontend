import TrackingWorker from './tracking.worker.ts?worker'
import type { TrackingJob, TrackingReply } from './workerProtocol'
import type { SubjectSample } from './track'

/** One SDK call owns the decoder and ONNX sessions. Termination also interrupts synchronous WASM. */
export async function runSubjectJob(
  job: TrackingJob,
  signal: AbortSignal,
  progress: (percent: number) => void,
) {
  signal.throwIfAborted()
  const worker = new TrackingWorker()
  let abort: (() => void) | undefined
  try {
    return await new Promise<SubjectSample[]>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      worker.onerror = () => reject(new Error('Tracking worker failed'))
      worker.onmessageerror = () => reject(new Error('Invalid tracking worker message'))
      worker.onmessage = ({ data }: MessageEvent<TrackingReply>) => {
        if (signal.aborted) return
        if (data.type === 'error') reject(new Error(data.message))
        else if (data.type === 'progress') progress(data.percent)
        else resolve(data.result)
      }
      worker.postMessage(job)
    })
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    worker.terminate()
  }
}

import TrackingWorker from './tracking.worker.ts?worker'
import type { TrackingJob, TrackingReply } from './workerProtocol'
import type { Box, SubjectSample } from './track'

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
    return await new Promise<Box | null | SubjectSample[]>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      worker.onerror = () => reject(new Error('Tracking worker failed'))
      worker.onmessageerror = () => reject(new Error('Invalid tracking worker message'))
      worker.onmessage = ({ data }: MessageEvent<TrackingReply>) => {
        if (data.type === 'error') reject(new Error(data.message))
        else if (data.type === 'progress') progress(data.percent)
        else resolve(data.result)
      }
      // The PTC Worker already cloned the image for this request. Its original handle stays valid.
      const transfer = job.type === 'segment' ? [job.image.data.buffer] : []
      worker.postMessage(job, transfer)
    })
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
    worker.terminate()
  }
}

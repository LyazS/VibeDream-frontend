import TrackingWorker from './tracking.worker.ts?worker'
import type {
  Segmentation,
  TrackingInput,
  TrackingJob,
  TrackingReply,
  TrackingRequest,
} from './workerProtocol'

export class TrackingError extends Error {
  constructor(
    message: string,
    readonly index: number,
  ) {
    super(message)
  }
}

/** A modal owns one lazy worker. Jobs are serialized, so stop and rollback
 * complete before another job can reuse its decoder or ONNX sessions. */
export class TrackingClient {
  private worker?: Worker
  private reject?: (error: Error) => void

  constructor(private input: TrackingInput) {}

  dispose() {
    this.worker?.terminate()
    this.worker = undefined
    this.reject?.(new DOMException('Tracking closed', 'AbortError'))
  }

  async run(
    job: TrackingJob,
    signal: AbortSignal,
    update: (event: Exclude<TrackingReply, { type: 'done' | 'error' }>) => void,
  ): Promise<Segmentation | undefined> {
    signal.throwIfAborted()
    if (this.reject) throw new Error('Tracking already running')
    const worker = this.worker ?? new TrackingWorker()
    const send = (message: TrackingRequest) => worker.postMessage(message)
    let timer: ReturnType<typeof setTimeout> | undefined
    const abort = () => {
      send({ type: 'cancel' })
      // A synchronous WASM call cannot process a cancel message until it returns.
      timer = setTimeout(() => this.dispose(), 1000)
    }
    try {
      return await new Promise<Segmentation | undefined>((resolve, reject) => {
        this.reject = reject
        worker.onerror = () => reject(new Error('Tracking worker failed'))
        worker.onmessageerror = () => reject(new Error('Invalid tracking worker message'))
        worker.onmessage = ({ data }: MessageEvent<TrackingReply>) => {
          try {
            if (data.type === 'error') reject(new TrackingError(data.message, data.index))
            else if (data.type === 'done') resolve(data.selection)
            else if (!signal.aborted || data.type === 'batch') update(data)
          } catch (error) {
            reject(error)
          } finally {
            if (data.type === 'batch' && data.preview) {
              data.preview.close()
              send({ type: 'painted' })
            }
          }
        }
        signal.addEventListener('abort', abort, { once: true })
        if (!this.worker) {
          this.worker = worker
          send({ type: 'init', input: this.input })
        }
        send({ type: 'start', job })
      })
    } catch (error) {
      if (!(error instanceof TrackingError)) this.dispose()
      throw error
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      this.reject = undefined
      worker.onmessage = worker.onerror = worker.onmessageerror = null
    }
  }
}

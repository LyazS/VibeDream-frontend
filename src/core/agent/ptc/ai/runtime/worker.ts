export type Reply<P, R> = { id: number } & (
  | { type: 'progress'; event: P }
  | { type: 'done'; result: R }
  | { type: 'error'; message: string }
)

export interface AnalysisOptions<P> {
  signal?: AbortSignal
  assertActive?: () => void
  onProgress?: (event: P) => void
}

export interface RequestOptions<P, R> extends AnalysisOptions<P> {
  validProgress?: (event: P) => boolean
  valid: (result: R) => boolean
  transfer?: Transferable[]
  idleMs?: number
}

export class AnalysisError extends Error {}

/** 每个任务或流独占一个通道。只允许一个请求挂起，旧序号的回信不能完成下一次请求。 */
export class AnalysisWorker {
  private readonly worker: Worker
  private serial = 0
  private pending?: (reason: unknown) => void
  private closed = false

  constructor(create: () => Worker) {
    const worker = (this.worker = create())
    worker.onerror = (event) => this.dispose(new Error(event?.message || '分析线程执行失败'))
    worker.onmessageerror = () => this.dispose(new Error('分析线程消息解码失败'))
  }

  request<P, R>(input: unknown, options: RequestOptions<P, R>): Promise<R> {
    const { signal, assertActive, valid, validProgress, onProgress, idleMs, transfer } = options
    return new Promise<R>((resolve, reject) => {
      signal?.throwIfAborted()
      assertActive?.()
      if (this.closed || this.pending) throw Error('分析线程已关闭或忙碌')
      const id = ++this.serial
      const worker = this.worker
      let timer: ReturnType<typeof setTimeout> | undefined
      const refresh = () => {
        if (!idleMs) return
        clearTimeout(timer)
        timer = setTimeout(() => this.dispose(Error('分析线程响应超时')), idleMs)
      }
      const abort = () => this.dispose(signal?.reason)
      const finish = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        worker.onmessage = null
        this.pending = undefined
      }
      const fail = (reason: unknown) => {
        finish()
        reject(reason)
      }
      this.pending = fail
      signal?.addEventListener('abort', abort, { once: true })
      worker.onmessage = ({ data }: MessageEvent<Reply<P, R>>) => {
        if (this.pending !== fail) return
        try {
          if (Number.isSafeInteger(data?.id) && data.id > 0 && data.id < id) return
          if (data?.id !== id) throw Error('分析线程消息序号无效')
          assertActive?.()
          if (data.type === 'progress' && validProgress?.(data.event)) {
            refresh()
            onProgress?.(data.event)
          } else if (data.type === 'done' && valid(data.result)) {
            finish()
            resolve(data.result)
          } else if (data.type === 'error' && typeof data.message === 'string') {
            fail(new AnalysisError(data.message))
          } else throw Error('分析线程回复无效')
        } catch (error) {
          this.dispose(error)
        }
      }
      try {
        refresh()
        worker.postMessage({ id, input }, transfer ?? [])
      } catch (error) {
        this.dispose(error)
      }
    })
  }

  dispose(reason?: unknown) {
    if (this.closed) return
    this.closed = true
    this.pending?.(reason ?? new DOMException('分析已停止', 'AbortError'))
    const worker = this.worker
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    try {
      worker.terminate()
    } catch (error) {
      console.warn('释放分析线程失败', error)
    }
  }
}

import { AnalysisWorker, type RequestOptions } from './worker'

export type StreamCommand<T> = { type: 'start' | 'single'; job: T } | { type: 'next' | 'close' }

/** 按需取样。正常结束或提前退出先让算法释放解码资源，取消时直接终止同步 Wasm。 */
export async function* runStream<T, P, R>(
  create: () => Worker,
  job: T,
  count: number,
  options: RequestOptions<P, R> & { signal: AbortSignal },
): AsyncGenerator<R, void> {
  const { signal, ...request } = options
  signal.throwIfAborted()
  request.assertActive?.()
  const worker = new AnalysisWorker(create)
  // 一个监听器覆盖挂起请求和两次拉取之间的空闲期。
  const abort = () => worker.dispose(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted()
      const command: StreamCommand<T> = i ? { type: 'next' } : { type: 'start', job }
      yield await worker.request(command, request)
    }
  } finally {
    try {
      signal.throwIfAborted()
      await worker.request({ type: 'close' }, { valid: (value) => value === null, idleMs: 1000 })
    } catch {
      // 已失联或取消的线程不能再回复。收尾不覆盖原始错误。
    } finally {
      signal.removeEventListener('abort', abort)
      worker.dispose()
    }
  }
}

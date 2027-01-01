import { AnalysisWorker, type RequestOptions } from './worker'

/** 单次调用由调度器等待收尾。线程只在本次请求内使用，不进入跨调用的资源表。 */
export async function runTask<P, R>(
  create: () => Worker,
  input: unknown,
  options: RequestOptions<P, R>,
): Promise<R> {
  options.signal?.throwIfAborted()
  options.assertActive?.()
  const worker = new AnalysisWorker(create)
  try {
    return await worker.request(input, options)
  } finally {
    worker.dispose()
  }
}

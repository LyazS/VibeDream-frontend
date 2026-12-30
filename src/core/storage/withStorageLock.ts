const localLocks = new Map<string, Promise<void>>()

/** 只有排队阶段允许调用方提前退出。队尾始终跟随真实持锁者，进入回调后由操作自己处理取消。 */
export function enqueueStorageOperation<T>(
  previous: Promise<void>,
  run: () => Promise<T>,
  signal?: AbortSignal,
) {
  let rejectWaiting: ((reason: unknown) => void) | undefined
  const abort = () => rejectWaiting?.(signal?.reason)
  const pending = previous.then(() => {
    signal?.removeEventListener('abort', abort)
    rejectWaiting = undefined
    signal?.throwIfAborted()
    return run()
  })
  const tail = pending.then(
    () => {},
    () => {},
  )
  if (!signal) return { tail, result: pending }
  const result = new Promise<T>((resolve, reject) => {
    rejectWaiting = reject
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    pending.then(resolve, reject)
  })
  return { tail, result }
}

/** Serialize related storage operations within the current page. */
export async function withStorageLock<T>(
  key: string,
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted()
  const { tail, result } = enqueueStorageOperation(
    localLocks.get(key) ?? Promise.resolve(),
    run,
    signal,
  )
  localLocks.set(key, tail)
  void tail.then(() => {
    if (localLocks.get(key) === tail) localLocks.delete(key)
  })
  return result
}

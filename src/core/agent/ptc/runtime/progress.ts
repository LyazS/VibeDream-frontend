import { shallowReactive } from 'vue'

type ProgressSource = { percent: number | undefined }

// 分割流可以跨子调用存活。嵌套分析结束后恢复外层进度，允许流乱序关闭。
const progress = shallowReactive(new Map<string, ProgressSource[]>())

export function getPtcProgress(id: string) {
  return progress.get(id)?.at(-1)
}

export function startPtcProgress(id: string, source: ProgressSource, signal?: AbortSignal) {
  signal?.throwIfAborted()
  progress.set(id, [...(progress.get(id) ?? []), source])
  function release() {
    signal?.removeEventListener('abort', release)
    const active = progress.get(id)
    if (!active?.includes(source)) return
    if (active.length === 1) progress.delete(id)
    else
      progress.set(
        id,
        active.filter((item) => item !== source),
      )
  }
  signal?.addEventListener('abort', release, { once: true })
  return release
}

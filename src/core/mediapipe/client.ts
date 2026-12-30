import { abortable } from '@/core/utils/abortable'
import type { Command, Config, Delegate, Input, Job, Reply, Resources, Stage } from './protocol'
import { loadResources } from './resources'

export const preferredDelegate: Delegate =
  import.meta.env.VITE_MEDIAPIPE_DELEGATE === 'GPU' ? 'GPU' : 'CPU'

export class AnalysisFailure extends Error {
  constructor(readonly stage: Stage) {
    super(stage + '失败')
  }
}

async function* run(job: Job, resources: Resources, signal: AbortSignal) {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./mediapipe.worker.ts', import.meta.url), { type: 'module' })
  let rejectPending: ((reason: unknown) => void) | undefined
  let lost = false
  function terminate() {
    if (lost) return
    lost = true
    worker.terminate()
    rejectPending?.(signal.reason ?? new AnalysisFailure('Worker'))
  }
  worker.onerror = worker.onmessageerror = terminate
  signal.addEventListener('abort', terminate, { once: true })
  function request(message: Command) {
    signal.throwIfAborted()
    if (lost) throw new AnalysisFailure('Worker')
    return new Promise<Reply>((resolve, reject) => {
      rejectPending = reject
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (lost) return
        rejectPending = undefined
        resolve(data)
      }
      worker.postMessage(message)
    })
  }
  try {
    let command: Command = { type: 'start', job, resources }
    while (true) {
      const reply = await request(command)
      if (reply.type !== 'sample')
        throw new AnalysisFailure(reply.type === 'error' ? reply.stage : 'Worker')
      yield { frame: reply.frame, items: reply.items, delegate: job.delegate }
      if ('image' in job.input || reply.frame + job.input.range.step >= job.input.range.stop) return
      command = { type: 'next' }
    }
  } finally {
    // 正常结束和 break 等待解码器释放；取消或 Worker 失联时直接中断同步 Wasm。
    if (!lost) {
      const timer = setTimeout(terminate, 1000)
      try {
        await request({ type: 'close' })
      } catch {
        /* 保留原始错误 */
      }
      clearTimeout(timer)
    }
    signal.removeEventListener('abort', terminate)
    if (!lost) terminate()
  }
}

export async function* analyze(
  config: Config,
  input: Input,
  signal: AbortSignal,
  progress: (ratio: number) => void,
  current: () => void,
  delegate: Delegate = preferredDelegate,
) {
  signal.throwIfAborted()
  const resources = await abortable(
    loadResources(config.name, signal, (ratio) => {
      if (!signal.aborted) progress(ratio)
    }),
    signal,
  ).catch(() => {
    signal.throwIfAborted()
    current()
    throw new AnalysisFailure('资源加载')
  })
  current()
  let delivered = false
  try {
    for await (const sample of run({ config, input, delegate }, resources, signal)) {
      delivered = true
      yield sample
    }
  } catch (error) {
    current()
    if (
      delegate !== 'GPU' ||
      delivered ||
      !(error instanceof AnalysisFailure) ||
      (error.stage !== '初始化' && error.stage !== '推理')
    )
      throw error
    // 新 Worker 从第一帧重建时序状态，不在流中途拼接不同后端。
    yield* run({ config, input, delegate: 'CPU' }, resources, signal)
  }
}

import {
  PtcError,
  type Completion,
  type Execution,
  type FromWorker,
  type ToWorker,
  type Request,
  type Response,
} from '../shared/protocol'
import { validRunFailure } from '../shared/runOutput'
import type { ExecutionLease, ExecutionContext } from './execution'

type Dispatch = (execution: ExecutionContext, request: Request) => Promise<Response>
interface Channel {
  readonly worker: Worker
  readonly generation: number
  readonly execution: ExecutionContext
  readonly lease: ExecutionLease
  readonly dispatch: Dispatch
  readonly isolated: (method: Request['name']) => boolean
  readonly resolve: (result: Completion) => void
  lastId: number
  pending?: { work: Promise<Response>; isolated: boolean }
}

function positive(n: number) {
  return Number.isSafeInteger(n) && n > 0
}
function validCompletion(result: Completion) {
  if (
    !result ||
    Object.getPrototypeOf(result) !== Object.prototype ||
    Object.keys(result).some((k) => k !== 'failure')
  )
    return false
  return result.failure === undefined || validRunFailure(result.failure)
}
function lost() {
  return new PtcError('worker_lost', '本次脚本 Worker 故障，请先核对已提交的操作')
}

// 仅用于消息配对。Worker 实例与私有通道同时校验，旧消息不能影响新调用。
let nextGeneration = 0

export class WorkerBridge {
  private channel?: Channel
  run(
    execution: ExecutionContext,
    lease: ExecutionLease,
    input: Execution,
    dispatch: Dispatch,
    isolated: (method: Request['name']) => boolean,
  ) {
    execution.assertActive()
    let worker: Worker
    try {
      worker = new Worker(new URL('../worker/worker.ts', import.meta.url), { type: 'module' })
    } catch {
      throw new PtcError('worker_lost', '无法启动 QuickJS Worker')
    }
    const generation = ++nextGeneration
    const done = new Promise<Completion>((resolve) => {
      this.channel = {
        worker,
        generation,
        execution,
        lease,
        dispatch,
        isolated,
        resolve,
        lastId: 0,
      }
    })
    if (lease.signal.aborted) {
      this.abort()
      return done
    }
    lease.signal.addEventListener('abort', this.abort, { once: true })
    worker.onerror = worker.onmessageerror = () => {
      if (this.channel?.worker === worker) lease.stop(lost())
    }
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      const channel = this.channel
      if (channel?.worker !== worker) return
      if (data && positive(data.generation) && data.generation < generation) return
      try {
        execution.assertActive()
        if (data?.generation !== generation || channel.pending) throw lost()
        this.receive(channel, data)
      } catch (error) {
        lease.stop(error instanceof PtcError ? error : lost())
      }
    }
    try {
      execution.assertActive()
      worker.postMessage({ type: 'run', generation, input } satisfies ToWorker)
    } catch (error) {
      lease.stop(error instanceof PtcError ? error : lost())
    }
    return done
  }
  private receive(channel: Channel, data: FromWorker) {
    const { execution, lease, worker, generation } = channel
    switch (data.type) {
      case 'text':
        if (typeof data.text !== 'string' || !data.text.endsWith('\n')) throw lost()
        execution.result.text(data.text)
        return
      case 'done':
        if (!validCompletion(data.result)) throw lost()
        if (!lease.finish()) return
        this.detach(channel)
        channel.resolve(data.result)
        return
      case 'call': {
        const { id, request } = data
        if (id !== ++channel.lastId || typeof request?.name !== 'string') throw lost()
        const isolated = channel.isolated(request.name)
        // 先登记再进入业务，防止同步编辑回调触发停止时漏掉提交屏障。
        const work = Promise.resolve().then(() => {
          execution.assertActive()
          return channel.dispatch(execution, request)
        })
        channel.pending = { work, isolated }
        void work
          .then((response) => {
            if (this.channel !== channel) return
            execution.assertActive()
            channel.pending = undefined
            worker.postMessage({ type: 'reply', generation, id, response } satisfies ToWorker)
          })
          .catch((error) => lease.stop(error instanceof PtcError ? error : lost()))
        return
      }
      default:
        throw lost()
    }
  }
  private detach(channel: Channel) {
    this.channel = undefined
    channel.lease.signal.removeEventListener('abort', this.abort)
    channel.execution.result.stop()
    const { worker } = channel
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    try {
      worker.terminate()
    } catch (error) {
      channel.execution.resources.cleanupFailed(error)
    }
  }
  private abort = () => {
    const channel = this.channel
    if (!channel) return
    this.detach(channel)
    // Worker 立即销毁。只有隔离读取允许迟到，写入、发布与资源操作必须先收尾。
    const finish = () => channel.resolve({})
    const { pending } = channel
    if (pending && !pending.isolated) void pending.work.then(finish, finish)
    else finish()
  }
}

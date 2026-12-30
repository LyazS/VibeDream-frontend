import {
  PtcError,
  type Completion,
  type Execution,
  type FromWorker,
  type ToWorker,
  type Request,
  type Response,
} from '../shared/protocol'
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
  readonly reject: (reason: unknown) => void
  lastId: number
  pending?: { id: number; work: Promise<Response>; isolated: boolean }
}

function validCompletion(result: Completion) {
  if (typeof result?.closed !== 'boolean') return false
  const { failure, usage } = result
  if (
    failure !== undefined &&
    (typeof failure?.code !== 'string' ||
      typeof failure.message !== 'string' ||
      (failure.frames !== undefined &&
        (!Array.isArray(failure.frames) ||
          failure.frames.some((frame) => typeof frame?.file !== 'string'))))
  )
    return false
  return (
    usage === undefined ||
    (Number.isSafeInteger(usage?.mediaBytes) &&
      usage.mediaBytes >= 0 &&
      (usage.jsBytes === undefined ||
        (Number.isSafeInteger(usage.jsBytes) && usage.jsBytes >= 0)) &&
      Array.isArray(usage.modules) &&
      usage.modules.every((name) => typeof name === 'string'))
  )
}

function lost() {
  return new PtcError('worker_lost', '脚本环境已丢失，请重读工程后再决定下一步')
}

/** 空闲监听器只引用桥和 Worker。每次 run 仅允许一个 Asyncify 请求。 */
export class WorkerBridge {
  private worker?: Worker
  private channel?: Channel
  private generation = 0
  private barrier?: Promise<void>
  constructor(private readonly onLoss: () => void) {}
  get ready() {
    return !!this.worker
  }
  private post(worker: Worker, message: ToWorker) {
    worker.postMessage(message)
  }
  private open() {
    if (this.worker) return this.worker
    let worker: Worker
    try {
      worker = new Worker(new URL('../worker/worker.ts', import.meta.url), { type: 'module' })
    } catch {
      throw new PtcError('worker_lost', '无法启动 QuickJS Worker')
    }
    this.worker = worker
    worker.onerror = worker.onmessageerror = () => {
      if (worker !== this.worker) return
      if (this.channel) this.channel.lease.stop(lost())
      else {
        this.close(true)
        this.onLoss()
      }
    }
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      const channel = this.channel
      if (!channel || this.worker !== worker || channel.worker !== worker) return
      if (data && Number.isSafeInteger(data.generation) && data.generation < channel.generation)
        return
      if (data?.generation !== channel.generation || channel.pending)
        return channel.lease.stop(lost())
      try {
        channel.execution.assertActive()
        this.receive(channel, data)
      } catch (error) {
        channel.lease.stop(error instanceof PtcError ? error : lost())
      }
    }
    return worker
  }
  run(
    execution: ExecutionContext,
    lease: ExecutionLease,
    input: Execution,
    dispatch: Dispatch,
    isolated: (method: Request['name']) => boolean,
  ) {
    execution.assertActive()
    const worker = this.open()
    const generation = ++this.generation
    return new Promise<Completion>((resolve, reject) => {
      this.channel = {
        worker,
        generation,
        execution,
        lease,
        dispatch,
        isolated,
        resolve,
        reject,
        lastId: 0,
      }
      lease.signal.addEventListener('abort', this.abort, { once: true })
      try {
        this.post(worker, { type: 'run', generation, input })
      } catch {
        lease.stop(lost())
      }
    })
  }
  private receive(channel: Channel, data: FromWorker) {
    const { execution, lease, worker, generation } = channel
    switch (data.type) {
      case 'text':
        if (
          !Array.isArray(data.shown) ||
          data.shown.some(
            (item) =>
              item.type !== 'json' && (item.type !== 'text' || typeof item.text !== 'string'),
          )
        )
          return lease.stop(lost())
        execution.result.text(data.shown)
        return
      case 'release':
        if (
          !Array.isArray(data.refs) ||
          data.refs.some((id) => !Number.isSafeInteger(id) || id < 1)
        )
          return lease.stop(lost())
        execution.session.snapshots.release(data.refs)
        return
      case 'done':
        if (!validCompletion(data.result)) return lease.stop(lost())
        if (lease.finish()) {
          this.detach(channel)
          channel.resolve(data.result)
        }
        return
      case 'call': {
        const { id, request } = data
        if (id !== ++channel.lastId || typeof request?.name !== 'string') return lease.stop(lost())
        // 先登记再进入业务，防止同步编辑回调触发停止时漏掉提交屏障。
        const work = Promise.resolve().then(() => {
          execution.assertActive()
          return channel.dispatch(execution, request)
        })
        channel.pending = { id, work, isolated: channel.isolated(request.name) }
        void work
          .then((response) => {
            if (this.channel !== channel || channel.pending?.id !== id) return
            execution.assertActive()
            channel.pending = undefined
            this.post(worker, { type: 'reply', generation, id, response })
          })
          .catch((error) => lease.stop(error instanceof PtcError ? error : lost()))
        return
      }
      default:
        lease.stop(lost())
    }
  }
  private detach(channel: Channel) {
    this.channel = undefined
    channel.lease.signal.removeEventListener('abort', this.abort)
  }
  private abort = () => {
    const channel = this.channel
    if (!channel) return
    this.detach(channel)
    const { pending } = channel
    if (pending && !pending.isolated)
      this.barrier = pending.work.then(
        () => {},
        () => {},
      )
    this.close(true)
    channel.reject(channel.lease.signal.reason)
  }
  async drain() {
    await this.barrier
    this.barrier = undefined
  }
  close(force: boolean) {
    const worker = this.worker
    if (!worker) return
    this.worker = undefined
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    if (force) worker.terminate()
    else
      try {
        this.post(worker, { type: 'close' })
      } catch {
        worker.terminate()
      }
  }
}

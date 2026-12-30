import { shallowRef } from 'vue'
import type { ToolExecutionContext, ToolResult } from '../runtime/toolTypes'
import { createDispatcher, type AnalysisCache } from './dispatch'
import { createSnapshots } from './editing'
import { asFailure } from './files'
import { formatFailure } from './formatFailure'
import type { PtcMemory } from './memory'
import {
  check,
  PtcError,
  type Authorize,
  type Completion,
  type Execution,
  type FromWorker,
  type ToWorker,
} from './protocol'
import type { RunJsArgs, RunOutput } from './sdk.generated'

function send(worker: Worker, data: ToWorker) {
  worker.postMessage(data)
}
type Dispatcher = ReturnType<typeof createDispatcher>

/** 一个内存会话独占。旧 Worker 和旧代次都不能提交到后一次脚本。 */
export class PtcTurn {
  private worker?: Worker
  private readonly usage = shallowRef<PtcMemory>()
  private lostWhileIdle = false
  private analysis: AnalysisCache = {}
  private snapshots = createSnapshots()
  private generation = 0
  private count = 0
  private active?: AbortController
  private disposed = false
  private owner?: string

  constructor(private readonly allow: Authorize) {}

  get memory() {
    return this.usage.value
  }

  captureInput() {
    if (!this.lostWhileIdle) return this.memory
    this.lostWhileIdle = false
    return 'reset' as const
  }

  private closeWorker(force: boolean) {
    const worker = this.worker
    try {
      this.analysis.engine?.dispose()
    } catch (error) {
      console.warn('释放脚本分析引擎失败', error)
    }
    this.analysis = {}
    this.worker = undefined
    if (!worker) return
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    this.usage.value = undefined
    this.snapshots = createSnapshots()
    this.count = 0
    if (force) worker.terminate()
    else {
      send(worker, { type: 'close' })
      setTimeout(() => worker.terminate(), 1000)
    }
  }

  dispose() {
    this.disposed = true
    this.active?.abort(new PtcError('cancelled', '会话环境已释放'))
    this.closeWorker(!!this.active)
  }

  async execute(args: RunJsArgs, context: ToolExecutionContext): Promise<ToolResult> {
    const owner = JSON.stringify([context.userId, context.projectId, context.sessionId])
    const output: RunOutput = {
      runtime: { state: this.worker ? 'ready' : 'uninitialized', executionCount: this.count },
      shown: [],
      subcalls: { succeeded: 0, failed: 0 },
      changes: [],
    }
    const controller = new AbortController()
    const { signal } = controller
    const cancel = () => controller.abort(new PtcError('cancelled', '执行已取消'))
    const invalidate = () => controller.abort(new PtcError('workspace_changed', '工程实例已切换'))
    const timeout = args.timeoutMs ?? 120000
    const deadline = Date.now() + timeout
    const timer = setTimeout(
      () => controller.abort(new PtcError('timeout', '脚本执行超时')),
      timeout,
    )
    let dispatcher: Dispatcher | undefined
    try {
      check(!this.active, '已有脚本正在执行', 'runtime_busy')
      check(
        !this.disposed && (!this.owner || this.owner === owner),
        '执行归属已失效',
        'workspace_changed',
      )
      this.active = controller
      this.owner = owner
      // 用户输入后、模型生成脚本期间 Worker 也可能退出。先报告丢失，避免在空环境误执行。
      if (this.lostWhileIdle) {
        this.lostWhileIdle = false
        output.runtime.state = 'closed'
        throw new PtcError('worker_lost', '脚本环境已丢失，本次脚本未执行')
      }
      context.signal.addEventListener('abort', cancel, { once: true })
      if (context.signal.aborted) cancel()
      signal.throwIfAborted()
      dispatcher = createDispatcher(
        { ...context, signal },
        output,
        this.snapshots,
        this.allow,
        this.analysis,
      )
      dispatcher.invalidated?.addEventListener('abort', invalidate, { once: true })
      if (dispatcher.invalidated?.aborted) invalidate()
      signal.throwIfAborted()
      let source = args.script
      if (args.mode === 'file') {
        const file = await dispatcher.script(args.script)
        source = file.content
        output.runtime.scriptPath = file.path
        output.runtime.revision = file.revision!
      }
      check(source.trim(), '脚本内容为空')
      const help = await dispatcher.prepare()
      dispatcher.assertActive()
      try {
        this.worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      } catch {
        throw new PtcError('worker_lost', '无法启动 QuickJS Worker')
      }
      output.runtime.executionCount = ++this.count
      output.runtime.state = 'ready'
      const result = await this.evaluate(this.worker, dispatcher, output, controller, {
        source,
        executionCount: this.count,
        filename: output.runtime.scriptPath ?? '@raw',
        options: args.options ?? {},
        help,
        deadline,
      })
      if (result.usage) {
        const { jsBytes, mediaBytes } = result.usage
        this.usage.value = { jsBytes, mediaBytes }
        Object.assign(output.runtime, result.usage)
      }
      if (result.failure) output.failure = result.failure
      if (result.closed) {
        output.runtime.state = 'closed'
        this.closeWorker(true)
      }
    } catch (error) {
      output.failure = asFailure(signal.aborted ? signal.reason : error)
      if (
        this.active === controller &&
        (signal.aborted || output.failure.code === 'workspace_changed')
      ) {
        output.runtime.state = output.runtime.executionCount ? 'closed' : 'uninitialized'
        this.closeWorker(true)
      }
    } finally {
      clearTimeout(timer)
      dispatcher?.invalidated?.removeEventListener('abort', invalidate)
      context.signal.removeEventListener('abort', cancel)
      await dispatcher?.close()
      // 文件收尾期间 Worker 也可能退出。保留已完成的结果，同时告知模型下次需要重建状态。
      if (!this.worker && output.runtime.state === 'ready') output.runtime.state = 'closed'
      if (this.active === controller) this.active = undefined
    }
    return {
      ...(dispatcher?.attachments?.length ? { attachIds: dispatcher.attachments } : {}),
      success: !output.failure,
      output: JSON.stringify(output),
      ...(output.failure && { error: formatFailure(output.failure) }),
    }
  }

  private async evaluate(
    worker: Worker,
    dispatcher: Dispatcher,
    output: RunOutput,
    controller: AbortController,
    input: Execution,
  ) {
    const generation = ++this.generation
    const { signal } = controller
    let pending: Promise<void> | undefined
    let settled = false
    const lost = () =>
      controller.abort(new PtcError('worker_lost', '脚本环境已丢失，请重读工程后再决定下一步'))
    const active = () =>
      !settled && worker === this.worker && generation === this.generation && !signal.aborted
    const done = new Promise<Completion>((resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          if (!settled && worker === this.worker) this.closeWorker(true)
          reject(signal.reason)
        },
        { once: true },
      )
      worker.onerror = worker.onmessageerror = lost
      worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (!active() || data.generation !== generation) return
        try {
          dispatcher.assertActive()
          if (pending) return lost()
          if (data.type === 'done') {
            settled = true
            resolve(data.result)
          } else if (data.type === 'release') {
            this.snapshots.release(data.refs)
          } else if (data.type === 'text') {
            const text = data.shown
              .map((item) => (item.type === 'text' ? item.text : JSON.stringify(item.value)))
              .join(' ')
            output.shown.push({ type: 'text', text: text + '\n' })
          } else {
            pending = dispatcher
              .call(data.request)
              .then((response) => {
                if (!active()) return
                dispatcher.assertActive()
                send(worker, { type: 'reply', generation, id: data.id, response })
              })
              .catch((error) => controller.abort(error))
              .finally(() => {
                pending = undefined
              })
          }
        } catch (error) {
          controller.abort(error)
        }
      }
      try {
        send(worker, { type: 'run', generation, input })
      } catch {
        lost()
      }
    })
    try {
      return await done
    } finally {
      settled = true
      worker.onmessage = null
      if (worker === this.worker) this.watchIdleWorker(worker)
      // 中止只关闭新调用。进入不可取消提交阶段的操作仍须记入 changes。
      await pending
    }
  }

  // 空闲期间不保留上次分派的闭包。切回会话时不能向模型报告已丢失的内存。
  private watchIdleWorker(worker: Worker) {
    worker.onerror = worker.onmessageerror = () => {
      if (worker !== this.worker) return
      this.closeWorker(true)
      if (this.active) this.active.abort(new PtcError('worker_lost', '脚本环境已丢失'))
      else this.lostWhileIdle = true
    }
  }
}

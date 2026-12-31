import { shallowRef } from 'vue'
import { abortable } from '@/core/utils/abortable'
import type { ToolExecutionContext, ToolResult } from '../../runtime/toolTypes'
import type { RunJsArgs, RunState, RunFailure } from '../shared/sdk.generated'
import type { PtcMemory } from '../shared/memory'
import { check, PtcError, type Authorize } from '../shared/protocol'
import { SnapshotStore } from '../modules/snapshots/snapshotStore'
import { ExecutionContext, ExecutionLease, type SessionServices } from './execution'
import { ResultCollector } from './result'
import { WorkerBridge } from './workerBridge'
import { asFailure } from './failure'

const loadHost = () => import('./host')

/** 一个编辑器页面只打开一个工程。Agent 按聊天会话持有环境，离开页面时统一释放。 */
export class PtcSession {
  private readonly usage = shallowRef<PtcMemory>()
  private readonly bridge = new WorkerBridge(() => {
    if (this.active) this.active.stop(new PtcError('worker_lost', '脚本环境已丢失'))
    else {
      this.dropEnvironment()
      this.lostWhileIdle = true
    }
  })
  private count = 0
  private lostWhileIdle = false
  private disposed = false
  private owner?: Pick<ToolExecutionContext, 'userId' | 'sessionId'>
  private services?: SessionServices
  private active?: ExecutionLease

  constructor(
    private readonly allow: Authorize,
    private readonly load = loadHost,
  ) {}
  get memory() {
    return this.usage.value
  }
  captureInput() {
    if (!this.lostWhileIdle) return this.memory
    this.lostWhileIdle = false
    return 'reset' as const
  }
  private dropEnvironment() {
    this.count = 0
    this.usage.value = undefined
    const old = this.services
    this.services = undefined
    if (!old) return
    // 未完成的隔离读取可能暂时持有旧上下文，主动解除对快照和推理缓存的引用。
    old.snapshots.clear()
    old.analysis.vision = undefined
    const engine = old.analysis.engine
    old.analysis.engine = undefined
    try {
      engine?.dispose()
    } catch (error) {
      console.warn('释放脚本分析引擎失败', error)
    }
  }
  /** 只有会话管理者可以永久释放入口。正在执行的脚本在提交和清理完成后释放环境。 */
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.lostWhileIdle = false
    this.active?.stop(new PtcError('cancelled', '脚本会话已释放'))
    this.bridge.close()
    if (!this.active) this.dropEnvironment()
  }

  async execute(args: RunJsArgs, tool: ToolExecutionContext): Promise<ToolResult> {
    const runtime: RunState = {
      state: this.bridge.ready ? 'ready' : 'uninitialized',
      executionCount: this.count,
    }
    const result = new ResultCollector()
    if (this.active)
      return result.seal(runtime, { code: 'runtime_busy', message: '已有脚本正在执行' })
    const { userId, sessionId } = tool
    if (
      this.disposed ||
      (this.owner && (this.owner.userId !== userId || this.owner.sessionId !== sessionId))
    )
      return result.seal(runtime, { code: 'workspace_changed', message: '执行归属已失效' })
    this.owner ??= { userId, sessionId }
    const lease = (this.active = new ExecutionLease(tool, args.timeoutMs))
    const { signal } = lease
    let execution: ExecutionContext | undefined
    let failure: RunFailure | undefined
    try {
      lease.check()
      if (this.lostWhileIdle) {
        this.lostWhileIdle = false
        runtime.state = 'closed'
        throw new PtcError('worker_lost', '脚本环境已丢失，本次脚本未执行')
      }
      const host = await abortable(this.load(), signal)
      lease.check()
      const store = host.editor()
      const workspace = store.captureLibraryContext()
      check(workspace.projectId === tool.projectId, '会话不属于当前工程', 'workspace_changed')
      this.services ??= { snapshots: new SnapshotStore(), analysis: {} }
      execution = new ExecutionContext(lease, store, workspace, this.services, result, this.allow)
      execution.assertActive()
      const prepared = await abortable(host.prepare(execution, args), signal)
      execution.assertActive()
      if (prepared.file) {
        runtime.scriptPath = prepared.file.path
        runtime.revision = prepared.file.revision!
      }
      const executionCount = this.count + 1
      const done = this.bridge.run(
        execution,
        lease,
        {
          source: prepared.source,
          filename: runtime.scriptPath ?? '@raw',
          executionCount,
          deadline: lease.deadline,
          options: args.options ?? {},
          capabilities: prepared.capabilities,
        },
        host.dispatch,
        host.isIsolatedRead,
      )
      runtime.state = 'ready'
      runtime.executionCount = this.count = executionCount
      const completion = await done
      failure = signal.aborted ? asFailure(signal.reason) : completion.failure
      // 致命错误始终使环境失效，即使收到的 closed 标志与错误码矛盾。
      if (
        completion.closed ||
        failure?.code === 'cancelled' ||
        failure?.code === 'timeout' ||
        failure?.code === 'worker_lost' ||
        failure?.code === 'workspace_changed'
      )
        this.bridge.close()
      if (completion.usage && this.bridge.ready) {
        const { jsBytes, mediaBytes, modules } = completion.usage
        runtime.jsBytes = jsBytes
        runtime.mediaBytes = mediaBytes
        runtime.modules = modules
        this.usage.value = { jsBytes, mediaBytes }
      }
    } catch (error) {
      failure = asFailure(signal.aborted ? signal.reason : error)
      if (failure.code === 'workspace_changed' || failure.code === 'worker_lost')
        this.bridge.close()
    } finally {
      lease.finish()
      if (execution && !(await execution.resources.dispose())) this.bridge.close()
      if (this.bridge.ready) {
        try {
          check(!this.disposed && tool.isCurrent(), '会话已失效', 'workspace_changed')
          execution?.workspace.assertActive()
        } catch {
          this.bridge.close()
        }
      }
      if (!this.bridge.ready) {
        if (runtime.state === 'ready') runtime.state = 'closed'
        this.dropEnvironment()
      }
    }
    try {
      return result.seal(runtime, failure)
    } finally {
      this.active = undefined
    }
  }
}

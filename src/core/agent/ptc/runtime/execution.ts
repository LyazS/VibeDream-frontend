import type { AssetPersistenceContext } from '@/core/asset/persistence'
import type { useUnifiedStore } from '@/core/unifiedStore'
import type { VisionCache } from '@/core/mediapipe/cache'
import type { SelectionCache } from '../modules/ai/segmentation'
import type { SnapshotStore } from '../modules/snapshots/snapshotStore'
import type { ToolExecutionContext } from '../../runtime/toolTypes'
import { hostMethods, localMethods } from '../shared/capabilitySnapshot'
import {
  check,
  PtcError,
  type Authorize,
  type HostMethod,
  type CapabilitySnapshot,
} from '../shared/protocol'
import { ExecutionResources } from './resources'
import { ResultCollector } from './result'

export interface SessionServices {
  readonly snapshots: SnapshotStore
  readonly analysis: SelectionCache & { vision?: VisionCache }
}
export type HostStore = ReturnType<typeof useUnifiedStore>
export interface CallContext {
  readonly execution: ExecutionContext
  readonly method: HostMethod
  readonly assertActive: () => void
}

/** 在首次 import 前取得执行权。终止事件同步竞争，后来的超时或停止不能覆盖先前的结果。 */
export class ExecutionLease {
  private readonly controller = new AbortController()
  readonly signal = this.controller.signal
  readonly deadline: number
  private readonly timer: ReturnType<typeof setTimeout>
  private finished = false
  constructor(
    readonly tool: ToolExecutionContext,
    timeout = 120000,
  ) {
    this.deadline = Date.now() + timeout
    this.timer = setTimeout(this.timeout, timeout)
    if (tool.signal.aborted) this.cancel()
    else tool.signal.addEventListener('abort', this.cancel, { once: true })
  }
  private cancel = () => this.stop(new PtcError('cancelled', '执行已取消'))
  private timeout = () => this.stop(new PtcError('timeout', '脚本执行超时'))
  stop = (reason: unknown) => {
    if (!this.finish()) return
    this.controller.abort(reason)
  }
  finish = () => {
    if (this.finished) return false
    this.finished = true
    clearTimeout(this.timer)
    this.tool.signal.removeEventListener('abort', this.cancel)
    return true
  }
  check = () => {
    if (Date.now() >= this.deadline) this.timeout()
    this.signal.throwIfAborted()
    check(!this.finished, '脚本已结束', 'cancelled')
    check(this.tool.isCurrent(), '会话已失效', 'workspace_changed')
  }
}

export class ExecutionContext {
  readonly signal: AbortSignal
  readonly deadline: number
  readonly toolCallId: string
  readonly modelCallId: string
  readonly resources = new ExecutionResources()
  private imageFormats: readonly string[] = []
  private readonly methods: Set<Parameters<Authorize>[0]>
  readonly tool: Readonly<ToolExecutionContext>

  constructor(
    lease: ExecutionLease,
    readonly store: HostStore,
    readonly workspace: AssetPersistenceContext,
    readonly session: SessionServices,
    readonly result: ResultCollector,
    private readonly allow: Authorize,
  ) {
    const { tool } = lease
    this.signal = lease.signal
    this.deadline = lease.deadline
    this.toolCallId = tool.toolCallId
    this.modelCallId = tool.modelCallId
    this.tool = Object.freeze({ ...tool, signal: this.signal })
    this.methods = new Set(
      [...hostMethods, ...localMethods].filter(
        (name) => (name !== 'outputImage' || !!tool.stageImage) && allow(name),
      ),
    )
    this.assertActive = () => {
      lease.check()
      try {
        workspace.assertActive()
      } catch {
        throw new PtcError('workspace_changed', '执行所属的工作区已失效')
      }
    }
  }
  readonly assertActive: () => void
  readonly authorized: Authorize = (name) => this.methods.has(name) && this.allow(name)
  restrict(snapshot: CapabilitySnapshot) {
    const effective = new Set(snapshot.methods)
    for (const name of this.methods) if (!effective.has(name)) this.methods.delete(name)
    this.imageFormats = snapshot.image
  }
  canEncodeImage(format: string) {
    return this.imageFormats.includes(format)
  }
  call(method: HostMethod): CallContext {
    const assertActive = () => {
      this.assertActive()
      check(this.authorized(method), '无权调用该 SDK 操作', 'unavailable')
    }
    assertActive()
    return Object.freeze({ execution: this, method, assertActive })
  }
}

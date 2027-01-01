import { abortable } from '@/core/utils/abortable'
import type { ToolExecutionContext, ToolResult } from '../../runtime/toolTypes'
import type { RunJsArgs, RunFailure } from '../shared/sdk.generated'
import { check, type Authorize } from '../shared/protocol'
import { ExecutionContext, ExecutionLease } from './execution'
import { ResultCollector } from './result'
import { WorkerBridge } from './workerBridge'
import { asFailure } from './failure'

const loadHost = () => import('./host')

/** 运行队列持有工程执行权，直至本次调用的提交和资源释放全部结束。 */
export async function executeScript(
  args: RunJsArgs,
  context: ToolExecutionContext,
  allow: Authorize,
  load = loadHost,
): Promise<ToolResult> {
  const tool = Object.freeze({ ...context })
  const lease = new ExecutionLease(tool, args.timeoutMs)
  const { signal } = lease
  const result = new ResultCollector()
  let execution: ExecutionContext | undefined
  let failure: RunFailure | undefined
  try {
    lease.check()
    const host = await abortable(load(), signal)
    lease.check()
    const store = host.editor()
    const workspace = store.captureLibraryContext()
    check(workspace.projectId === tool.projectId, '会话不属于当前工程', 'workspace_changed')
    execution = new ExecutionContext(lease, store, workspace, result, allow)
    execution.assertActive()
    const prepared = await abortable(host.prepare(execution, args), signal)
    execution.assertActive()
    const completion = await new WorkerBridge().run(
      execution,
      lease,
      {
        source: prepared.source,
        filename: execution.source.scriptPath ?? '@raw',
        deadline: lease.deadline,
        options: args.options ?? {},
        capabilities: prepared.capabilities,
      },
      host.dispatch,
      host.isIsolatedRead,
    )
    failure = signal.aborted ? asFailure(signal.reason) : completion.failure
  } catch (error) {
    failure = asFailure(signal.aborted ? signal.reason : error)
  } finally {
    lease.finish()
    result.stop()
    if (execution) {
      await execution.resources.dispose()
      execution.snapshots.clear()
    }
  }
  return result.seal(execution?.source ?? {}, failure)
}

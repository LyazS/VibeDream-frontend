import { asFailure } from '../runtime/failure'
import type { ExecutionContext } from '../runtime/execution'
import { check, PtcError, type HostMethod, type Request, type Response } from '../shared/protocol'
import { routeFor } from './registry'
import { validateRequest } from './validation'

export function isIsolatedRead(method: HostMethod) {
  return routeFor(method)?.isolated === true
}
export async function dispatch(execution: ExecutionContext, request: Request): Promise<Response> {
  const { result, toolCallId, signal } = execution
  const subcallId = result.begin(toolCallId)
  const { name } = request
  try {
    const route = routeFor(name)
    check(route, '未开放的 SDK 操作', 'unavailable')
    const ctx = execution.call(name)
    const response = await route.handler(ctx, validateRequest(request))
    ctx.assertActive()
    result.finish(!('error' in response))
    return response
  } catch (error) {
    result.finish(false)
    signal.throwIfAborted()
    const failure = asFailure(error)
    if (
      failure.code === 'workspace_changed' ||
      failure.code === 'cancelled' ||
      failure.code === 'timeout'
    )
      throw new PtcError(failure.code, failure.message)
    // 参数校验失败时资源可能仍然可用。只在宿主确已释放时通知脚本停止收尾。
    const id = request.writer?.id ?? request.stream?.id
    return {
      error: { ...failure, tool: name, subcallId },
      ...(id && !execution.resources.has(id) && { closed: true as const }),
    }
  }
}

import { useUnifiedStore } from '@/core/unifiedStore'
import type { ExecutionContext } from './execution'
import type { RunJsArgs } from '../shared/sdk.generated'
import { check } from '../shared/protocol'
import { resolveCapabilities } from './capabilities'

export { dispatch, isIsolatedRead } from '../sdk/dispatch'
export const editor = () => useUnifiedStore()

export async function prepare(execution: ExecutionContext, args: RunJsArgs) {
  let source = args.script
  if (args.mode === 'file') {
    const ctx = execution.call('fs.readText')
    const { scriptFile } = await import('../modules/fs')
    ctx.assertActive()
    const file = await scriptFile(ctx, args.script)
    ctx.assertActive()
    // 读到版本后，即使内容为空或设备探测失败，错误也能定位到本次文件。
    execution.source.scriptPath = file.path
    execution.source.revision = file.revision ?? undefined
    source = file.content
  }
  execution.assertActive()
  check(source.trim(), '脚本内容为空')
  const capabilities = await resolveCapabilities(execution)
  return { source, capabilities }
}

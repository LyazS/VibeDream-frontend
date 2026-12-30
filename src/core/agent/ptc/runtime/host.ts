import { useUnifiedStore } from '@/core/unifiedStore'
import type { ExecutionContext } from './execution'
import type { RunJsArgs } from '../shared/sdk.generated'
import { check } from '../shared/protocol'
import { resolveCapabilities } from './capabilities'

export { dispatch, isIsolatedRead } from '../sdk/dispatch'
export const editor = () => useUnifiedStore()

export async function prepare(execution: ExecutionContext, args: RunJsArgs) {
  let file
  if (args.mode === 'file') {
    const ctx = execution.call('fs.readText')
    const { scriptFile } = await import('../modules/fs')
    ctx.assertActive()
    file = await scriptFile(ctx, args.script)
  }
  execution.assertActive()
  const source = file?.content ?? args.script
  check(source.trim(), '脚本内容为空')
  const capabilities = await resolveCapabilities(execution)
  return { file, source, capabilities }
}

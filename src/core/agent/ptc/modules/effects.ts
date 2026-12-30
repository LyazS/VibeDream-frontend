import { isCustomEffectDirectory, resolveLibraryEntry } from '@/core/asset/files/libraryFileView'
import type { HostStore as Store } from '../runtime/execution'
import type { CompileResult } from '../shared/sdk.generated'
import { check } from '../shared/protocol'
import type { Handler } from '../sdk/handler'
export async function compile(
  store: Store,
  path: unknown,
  verify: () => void,
  signal?: AbortSignal,
): Promise<CompileResult> {
  check(typeof path === 'string' && path.startsWith('/'))
  const entry = resolveLibraryEntry(path)
  check(
    entry.kind === 'directory' && isCustomEffectDirectory(entry.directory),
    '需要效果包根目录',
    'not_an_effect_package',
  )
  try {
    const result = await store.recompileCustomEffectPackage(entry.directory.id, 'manual', signal)
    verify()
    const failures = [...new Set(result.failures.map((f) => f.message).filter(Boolean))].map(
      (message) => ({ message }),
    )
    return { compiledItemCount: result.compiledItemIds.length, failures, compileSkipped: null }
  } catch (error) {
    verify()
    const message = error instanceof Error ? error.message : String(error)
    const skipped = message.includes('预览渲染器未初始化')
    return {
      compiledItemCount: 0,
      failures: skipped ? [] : [{ message }],
      compileSkipped: skipped ? 'renderer_not_ready' : null,
    }
  }
}

export const compileEffect: Handler = async ({ execution, assertActive }, { args }) => ({
  value: await compile(execution.store, args[0], assertActive, execution.signal),
})

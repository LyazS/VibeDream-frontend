import { createVm } from '@/core/agent/ptc/worker/vm'
import type { Execution } from '@/core/agent/ptc/shared/protocol'

/** 多组用例共用模拟宿主，每个输入都在新的 QuickJS 中运行。 */
export function createScriptHarness(...args: Parameters<typeof createVm>) {
  let current: Awaited<ReturnType<typeof createVm>> | undefined
  function dispose() {
    current?.dispose()
    current = undefined
  }
  return {
    dispose,
    async run(input: Execution) {
      dispose()
      current = await createVm(...args)
      const result = await current.run(input)
      if (result.failure?.code === 'memory_exceeded') current = undefined
      return result
    },
  }
}

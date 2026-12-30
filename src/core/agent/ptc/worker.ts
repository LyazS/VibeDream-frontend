import { createVm } from './vm'
import type { FromWorker, Response, ToWorker } from './protocol'

let vm: Awaited<ReturnType<typeof createVm>> | undefined
let generation = 0
let running = false
let serial = 0
let resume: ((response: Response) => void) | undefined

const send = (message: FromWorker) => self.postMessage(message)
self.onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'close') {
    if (!running) vm?.dispose()
    self.close()
    return
  }
  if (data.type === 'reply') {
    if (generation !== data.generation || data.id !== serial || !resume) return
    const resolve = resume
    resume = undefined
    resolve(data.response)
    return
  }
  if (running || data.generation <= generation) return
  running = true
  generation = data.generation
  try {
    vm ??= await createVm(
      (request) =>
        new Promise((resolve) => {
          resume = resolve
          send({ type: 'call', generation, id: ++serial, request })
        }),
      (shown) => send({ type: 'text', generation, shown }),
      (refs) => send({ type: 'release', generation, refs }),
    )
    const result = await vm.run(data.input)
    try {
      result.usage = vm.usage()
    } catch (error) {
      // 用量查询也会在 QuickJS 内分配对象。堆已耗尽时保留原始错误和关闭信号。
      if (!result.closed || result.failure?.code !== 'memory_exceeded') throw error
    }
    send({ type: 'done', generation, result })
  } catch {
    send({
      type: 'done',
      generation,
      result: {
        closed: true,
        failure: { code: 'worker_lost', message: 'QuickJS 执行环境已丢失，请重新读取工程' },
      },
    })
  } finally {
    running = false
  }
}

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
      (shown) => send({ type: 'print', generation, shown }),
      (refs) => send({ type: 'release', generation, refs }),
    )
    const result = await vm.run(data.input)
    send({ type: 'done', generation, result: { ...result, usage: vm.usage() } })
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

import { createVm } from './vm'
import type { FromWorker, Response, ToWorker } from '../shared/protocol'

let vm: Awaited<ReturnType<typeof createVm>> | undefined
let generation = 0
let running = false
let serial = 0
let resume: ((response: Response) => void) | undefined

const send = (message: FromWorker) => self.postMessage(message)
self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.type !== 'run' && data.type !== 'reply') throw Error('无效的 Worker 消息')
  if (!Number.isSafeInteger(data.generation) || data.generation < 1) throw Error('无效的执行代次')
  if (data.generation < generation) return
  if (data.type === 'reply') {
    const { response } = data
    if (
      generation !== data.generation ||
      data.id !== serial ||
      !resume ||
      !response ||
      typeof response !== 'object' ||
      Object.hasOwn(response, 'value') === Object.hasOwn(response, 'error') ||
      ('error' in response &&
        (typeof response.error?.code !== 'string' || typeof response.error.message !== 'string'))
    )
      throw Error('无效的宿主回复')
    const resolve = resume
    resume = undefined
    resolve(data.response)
    return
  }
  if (running || data.generation === generation) throw Error('重复执行')
  const { input } = data
  if (
    !input ||
    !Number.isSafeInteger(input.executionCount) ||
    input.executionCount < 1 ||
    typeof input.source !== 'string' ||
    typeof input.filename !== 'string' ||
    !Number.isFinite(input.deadline) ||
    !input.options ||
    typeof input.options !== 'object' ||
    Array.isArray(input.options)
  )
    throw Error('无效的脚本输入')
  return run(data)
}

// 协议错误在同步消息处理器中抛出，确保主线程收到 error 并立即关闭失效环境。
async function run(data: Extract<ToWorker, { type: 'run' }>) {
  serial = 0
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
    if (resume) throw Error('脚本仍有挂起请求')
    // 用量查询也会分配对象。已关闭的 VM 不再进入 QuickJS。
    if (!result.closed) result.usage = vm.usage()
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
    resume = undefined
    running = false
  }
}

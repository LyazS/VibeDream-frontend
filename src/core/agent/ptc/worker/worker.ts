import { validRunFailure } from '../shared/runOutput'
import { createVm } from './vm'
import type { FromWorker, Response, ToWorker } from '../shared/protocol'

let generation = 0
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
      ('closed' in response && response.closed !== true) ||
      Object.hasOwn(response, 'value') === Object.hasOwn(response, 'error') ||
      ('error' in response && !validRunFailure(response.error))
    )
      throw Error('无效的宿主回复')
    const resolve = resume
    resume = undefined
    resolve(data.response)
    return
  }
  if (generation !== 0) throw Error('重复执行')
  const { input } = data
  if (
    !input ||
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
  generation = data.generation
  try {
    const vm = await createVm(
      (request) =>
        new Promise((resolve) => {
          if (resume) throw Error('重复挂起')
          resume = resolve
          send({ type: 'call', generation, id: ++serial, request })
        }),
      (text) => send({ type: 'text', generation, text }),
    )
    const result = await vm.run(data.input)
    if (resume) throw Error('脚本仍有挂起请求')
    // 耗尽内存后不能再进入来宾代码，宿主收到 done 即销毁线程。
    if (result.failure?.code !== 'memory_exceeded') {
      try {
        vm.dispose()
      } catch (error) {
        console.warn('释放 QuickJS 失败', error)
      }
    }
    send({ type: 'done', generation, result })
  } catch {
    send({
      type: 'done',
      generation,
      result: {
        failure: { code: 'worker_lost', message: 'QuickJS 执行失败，请核对已提交的操作' },
      },
    })
  } finally {
    resume = undefined
  }
}

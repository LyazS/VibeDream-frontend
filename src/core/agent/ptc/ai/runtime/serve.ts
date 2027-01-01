import type { Reply } from './worker'
import type { StreamCommand } from './stream'

let activeId = 0
function send(reply: Reply<unknown, unknown>, transfer: Transferable[] = []) {
  self.postMessage(reply, { transfer })
}

export function reportProgress(event: unknown) {
  if (activeId) send({ id: activeId, type: 'progress', event })
}

/** 只有点选引擎和逐帧流会在同一个专属 Worker 上接收连续请求。 */
export function serveTask<T, R>(
  run: (input: T) => Promise<R>,
  options: {
    reusable?: boolean
    transfer?: (result: R) => Transferable[]
    error?: (cause: unknown) => string
  } = {},
) {
  let serial = 0
  self.onmessageerror = () => {
    throw Error('分析请求解码失败')
  }
  self.onmessage = ({ data }: MessageEvent<{ id: number; input: T }>) => {
    if (activeId || data?.id !== serial + 1 || !('input' in data)) throw Error('分析请求无效')
    if (!options.reusable) self.onmessage = null
    const id = (activeId = ++serial)
    void execute(id, data.input)
  }
  async function execute(id: number, input: T) {
    try {
      const result = await run(input)
      send({ id, type: 'done', result }, options.transfer?.(result))
    } catch (error) {
      const message =
        options.error?.(error) ?? (error instanceof Error ? error.message : String(error))
      send({ id, type: 'error', message })
    } finally {
      activeId = 0
    }
  }
}

export function serveStream<T, R>(
  open: (job: T) => AsyncGenerator<R, void>,
  options: { transfer?: (result: R) => Transferable[]; error?: (cause: unknown) => string } = {},
) {
  let iterator: AsyncGenerator<R, void> | undefined
  serveTask<StreamCommand<T>, R | null>(
    async (command) => {
      if (command.type === 'close') {
        await iterator?.return()
        return null
      }
      if (command.type === 'start' || command.type === 'single') {
        if (iterator) throw Error('分析流已启动')
        iterator = open(command.job)
      } else if (command.type !== 'next') throw Error('分析指令无效')
      if (!iterator) throw Error('分析流未启动')
      try {
        const row = await iterator.next()
        if (row.done) throw Error('分析缺帧')
        return row.value
      } finally {
        if (command.type === 'single') await iterator.return()
      }
    },
    {
      reusable: true,
      transfer: (value) => (value === null ? [] : (options.transfer?.(value) ?? [])),
      error: options.error,
    },
  )
}

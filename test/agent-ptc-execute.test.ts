import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunJsArgs } from '@/core/agent/ptc/shared/sdk.generated'
import { executeScript } from '@/core/agent/ptc/runtime/execute'
import type { ExecutionContext, HostStore } from '@/core/agent/ptc/runtime/execution'
import type { RunOutput } from '@/core/agent/ptc/shared/sdk.generated'
import {
  PtcError,
  type FromWorker,
  type ToWorker,
  type Completion,
  type Request,
} from '@/core/agent/ptc/shared/protocol'
import type * as Host from '@/core/agent/ptc/runtime/host'
import { capabilities } from './fixtures/ptc'
import { failure, invalidFailures, mixed } from './fixtures/ptcResults'

class FakeWorker {
  onmessage?: (event: { data: FromWorker }) => void
  onerror?: () => void
  terminate = vi.fn()
  sent: ToWorker[] = []
  generation = 0
  constructor() {
    workers.push(this)
  }
  postMessage(data: ToWorker) {
    this.sent.push(data)
    if (data.type === 'run') {
      this.generation = data.generation
      started.resolve(this)
    } else if (data.type === 'reply') replied.resolve()
  }
  send(data: FromWorker) {
    this.onmessage?.({ data })
  }
  call(name: Request['name'] = 'fs.readText', id = 1) {
    this.send({
      type: 'call',
      generation: this.generation,
      id,
      request: { name, args: [], refs: [] },
    })
  }
  finish(result: Completion = {}) {
    this.send({ type: 'done', generation: this.generation, result })
  }
}
let workers: FakeWorker[]
function execute(args: RunJsArgs, context: typeof owner) {
  return executeScript(args, context, () => true, load)
}
let owner: Parameters<typeof executeScript>[1]
let controller: AbortController
let host: typeof Host
let started: PromiseWithResolvers<FakeWorker>, replied: PromiseWithResolvers<void>
let execution: ExecutionContext
let load: ReturnType<typeof vi.fn<() => Promise<typeof Host>>>
const capture = vi.fn(() => ({
  projectId: 'p',
  workspaceKey: 'w',
  assertActive: vi.fn(),
}))
const script = { script: 'const n=1', description: 'test' }
beforeEach(() => {
  workers = []
  vi.stubGlobal('Worker', FakeWorker)
  controller = new AbortController()
  owner = {
    projectId: 'p',
    userId: 'u',
    modelCallId: 'm',
    sessionId: 's',
    toolCallId: 't',
    signal: controller.signal,
    isCurrent: () => true,
  }
  started = Promise.withResolvers()
  replied = Promise.withResolvers()
  capture.mockClear()
  host = {
    editor: () => ({ projectId: 'p', captureLibraryContext: capture }) as unknown as HostStore,
    prepare: vi.fn(async (current: ExecutionContext) => {
      execution = current
      return { source: script.script, capabilities: capabilities() }
    }),
    dispatch: vi.fn(async () => ({ value: 1 })),
    isIsolatedRead: (name) => name === 'fs.readText',
  }
  load = vi.fn(async () => host)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function run(tool = owner): Promise<RunOutput> {
  const result = await execute(script, tool)
  return JSON.parse(result.output)
}
function next() {
  if (controller.signal.aborted) {
    controller = new AbortController()
    owner = { ...owner, signal: controller.signal }
  }
  started = Promise.withResolvers()
  return run()
}

describe('one-shot execution', () => {
  it('isolates instances, drops late messages and clears snapshots before the next owner', async () => {
    const first = run()
    const old = await started.promise
    const snapshots = execution.snapshots
    snapshots.scenes.set(1, 2)
    const late = old.onmessage!
    expect(old.sent[0]).toMatchObject({ type: 'run', input: { capabilities: capabilities() } })
    expect(JSON.stringify(old.sent)).not.toMatch(/"pages"|"executionCount"/)
    old.finish()
    expect(await first).toEqual({ shown: [], subcalls: { succeeded: 0, failed: 0 } })
    expect(snapshots.scenes.size).toBe(0)
    expect(old.terminate).toHaveBeenCalledOnce()
    started = Promise.withResolvers()
    const second = run({ ...owner, userId: 'other', sessionId: 'second' })
    const worker = await started.promise
    expect(worker).not.toBe(old)
    expect(execution.snapshots).not.toBe(snapshots)
    execution.snapshots.scenes.set(1, 3)
    late({ data: { type: 'text', generation: worker.generation, text: 'late\n' } })
    worker.send({ type: 'text', generation: old.generation, text: 'late\n' })
    expect(execution.snapshots.scenes.get(1)).toBe(3)
    worker.finish()
    expect(await second).toEqual({ shown: [], subcalls: { succeeded: 0, failed: 0 } })
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('retains all snapshots during the script and clears the table after a script failure', async () => {
    const pending = run()
    const worker = await started.promise
    const table = execution.snapshots
    table.scenes.set(table.allocate(), 100)
    table.addClip({
      kind: 'effect',
      identity: new WeakRef({} as never),
      options: {},
      value: { id: 'e', trackId: 't', kind: 'custom-effect', start: 0, stop: 1 },
    })
    worker.call()
    await replied.promise
    expect(table.scenes.size).toBe(1)
    expect(table.clips.size).toBe(1)
    worker.finish({ failure: { code: 'js_error', message: 'stopped' } })
    expect((await pending).failure?.code).toBe('js_error')
    expect(table.scenes.size).toBe(0)
    expect(table.clips.size).toBe(0)
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('cleans up a failed Worker constructor and can run immediately afterwards', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw Error('refused')
        }
      },
    )
    expect((await run()).failure?.code).toBe('worker_lost')
    expect(vi.getTimerCount()).toBe(0)
    vi.stubGlobal('Worker', FakeWorker)
    const retry = next()
    const worker = await started.promise
    worker.finish()
    expect((await retry).failure).toBeUndefined()
  })

  it('terminates even if construction invalidates the owner before listeners attach', async () => {
    vi.stubGlobal(
      'Worker',
      class extends FakeWorker {
        constructor() {
          super()
          controller.abort()
        }
      },
    )
    expect((await run()).failure?.code).toBe('cancelled')
    expect(workers[0]?.terminate).toHaveBeenCalledOnce()
    expect(workers[0]?.sent).toEqual([])
  })
})

describe('execution ownership', () => {
  it('rejects a stale session after loading the host before accessing the library', async () => {
    const gate = Promise.withResolvers<typeof Host>()
    load.mockReturnValueOnce(gate.promise)
    let current = true
    const pending = run({ ...owner, isCurrent: () => current })
    current = false
    gate.resolve(host)
    expect((await pending).failure?.code).toBe('workspace_changed')
    expect(capture).not.toHaveBeenCalled()
    expect(workers).toHaveLength(0)
  })

  it('rejects a session from a different project before preparing the script', async () => {
    expect((await run({ ...owner, projectId: 'foreign' })).failure?.code).toBe('workspace_changed')
    expect(host.prepare).not.toHaveBeenCalled()
    expect(workers).toHaveLength(0)
  })

  it('blocks Worker requests after the owning chat becomes invalid', async () => {
    let current = true
    const pending = run({ ...owner, isCurrent: () => current })
    const worker = await started.promise
    current = false
    worker.call('fs.write')
    expect((await pending).failure?.code).toBe('workspace_changed')
    expect(host.dispatch).not.toHaveBeenCalled()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('closes an invalid execution without permanently disposing the owning chat', async () => {
    const pending = run()
    const worker = await started.promise
    vi.mocked(host.dispatch).mockRejectedValueOnce(new PtcError('workspace_changed', '失效'))
    worker.call()
    expect(await pending).toMatchObject({
      failure: { code: 'workspace_changed' },
    })
    expect(worker.terminate).toHaveBeenCalledOnce()
    const fresh = next()
    const nextWorker = await started.promise
    expect(nextWorker).not.toBe(worker)
    nextWorker.finish()
    expect(await fresh).not.toHaveProperty('runtime')
  })
})

describe('preparation and dispatch', () => {
  it.each(['load', 'file', 'probe'])(
    'detaches an uncooperative %s before Worker startup and never runs a late script',
    async (phase) => {
      const gate = Promise.withResolvers<never>(),
        entered = Promise.withResolvers<void>()
      const hang = () => {
        entered.resolve()
        return gate.promise
      }
      if (phase === 'load') load.mockImplementationOnce(hang)
      else vi.mocked(host.prepare).mockImplementationOnce(hang)
      const pending = execute(
        phase === 'file' ? { ...script, mode: 'file', script: '/a.js' } : script,
        owner,
      )
      try {
        await entered.promise
        controller.abort()
        expect(JSON.parse((await pending).output)).toMatchObject({
          failure: { code: 'cancelled' },
        })
      } finally {
        gate.reject(Error('late'))
      }
      expect(workers).toHaveLength(0)
    },
  )
  it('charges first import time to the deadline and never starts a pre-cancelled import', async () => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<typeof Host>()
    load.mockReturnValueOnce(gate.promise)
    const pending = execute({ ...script, timeoutMs: 10 }, owner)
    vi.advanceTimersByTime(10)
    expect(JSON.parse((await pending).output)).toMatchObject({
      failure: { code: 'timeout' },
    })
    gate.resolve(host)
    controller.abort()
    expect((await run()).failure?.code).toBe('cancelled')
    expect(load).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    expect(workers).toHaveLength(0)
  })

  it('rejects failed file preparation without falling back to raw or starting an extra Worker', async () => {
    const file = { ...script, mode: 'file' as const, script: '/a.js' }
    const deny = () =>
      vi.mocked(host.prepare).mockRejectedValueOnce(new PtcError('unavailable', 'denied'))
    deny()
    expect(JSON.parse((await execute(file, owner)).output)).toMatchObject({
      failure: { code: 'unavailable' },
    })
    expect(workers).toHaveLength(0)
    const ok = next()
    const worker = await started.promise
    worker.finish()
    await ok
    deny()
    expect(JSON.parse((await execute(file, owner)).output)).toMatchObject({
      failure: { code: 'unavailable' },
    })
    expect(worker.sent).toHaveLength(1)
  })

  it.each(['fs.write', 'fs.readText'] as const)(
    'waits for committed work but isolates late reads (%s)',
    async (name) => {
      const gate = Promise.withResolvers<void>(),
        entered = Promise.withResolvers<void>()
      let finished = false
      vi.mocked(host.dispatch).mockImplementationOnce(async (ctx) => {
        entered.resolve()
        await gate.promise
        expect(ctx.signal.aborted).toBe(true)
        return { value: 1 }
      })
      const pending = run().then((r) => {
        finished = true
        return r
      })
      const worker = await started.promise
      worker.call(name)
      await entered.promise
      controller.abort()
      try {
        expect(worker.terminate).toHaveBeenCalledOnce()
        worker.finish()
        if (name === 'fs.write') {
          await new Promise((resolve) => setTimeout(resolve, 0))
          expect(finished).toBe(false)
        } else expect((await pending).failure?.code).toBe('cancelled')
      } finally {
        gate.resolve()
      }
      expect((await pending).failure?.code).toBe('cancelled')
      expect(worker.sent).toHaveLength(1)
    },
  )
  it.each(['overlap', 'serial', 'future'] as const)(
    'closes the channel on protocol mismatch (%s)',
    async (reason) => {
      const pending = run()
      const worker = await started.promise
      if (reason === 'overlap') {
        worker.call()
        worker.finish()
      }
      if (reason === 'serial') worker.call('fs.readText', 2)
      if (reason === 'future')
        worker.send({ type: 'done', generation: worker.generation + 1, result: {} })
      expect((await pending).failure?.code).toBe('worker_lost')
      expect(worker.terminate).toHaveBeenCalledOnce()
    },
  )
})

describe('completion and cleanup', () => {
  it('keeps a completed script when stop arrives during resource release', async () => {
    const pending = run()
    const worker = await started.promise
    const releasing = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    await execution.resources.register(
      'writer',
      'fs.createVideo',
      {} as never,
      () => {
        releasing.resolve()
        return gate.promise
      },
      execution.assertActive,
    )
    worker.finish()
    await releasing.promise
    controller.abort()
    expect(worker.terminate).toHaveBeenCalledOnce()
    gate.resolve()
    const completed = await pending
    expect(completed.failure).toBeUndefined()
    const following = next()
    const fresh = await started.promise
    expect(fresh).not.toBe(worker)
    fresh.finish()
    expect(await following).not.toHaveProperty('runtime')
  })

  it('retains the first result if cancellation and worker loss follow done during cleanup', async () => {
    const pending = run()
    const worker = await started.promise
    worker.send({
      type: 'text',
      generation: worker.generation,
      text: 'done\n',
    })
    const lost = worker.onerror!
    const release = vi.fn(async () => {
      lost()
    })
    await execution.resources.register('writer', 'fs.createVideo', {} as never, release, () => {})
    worker.finish()
    controller.abort()
    const result = await pending
    expect(result.failure).toBeUndefined()
    expect(result).toMatchObject({
      shown: [{ text: 'done\n' }],
    })
    expect(release).toHaveBeenCalledOnce()
  })
  it('cleans resources once in reverse order on failure, even when one cleanup throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pending = run()
    const worker = await started.promise
    const order: number[] = []
    const resources = execution.resources
    for (const n of [1, 2, 3]) {
      const id = await resources.register(
        'writer',
        'fs.createVideo',
        {} as never,
        async () => {
          order.push(n)
          if (n === 2) throw Error('broken')
        },
        () => {},
      )
      expect(() => resources.get('stream', 'fs.createVideo', id)).toThrow()
      expect(() => resources.get('writer', 'fs.write', id)).toThrow()
    }
    worker.finish({ failure: { code: 'js_error', message: 'original' } })
    expect(await pending).toMatchObject({
      failure: { message: 'original' },
    })
    expect(order).toEqual([3, 2, 1])
    expect(warn).toHaveBeenCalledOnce()
    expect(resources.size).toBe(0)
    const late = vi.fn()
    await expect(
      resources.register('writer', 'fs.createVideo', {} as never, late, () => {}),
    ).rejects.toMatchObject({ code: 'invalid_handle' })
    expect(late).toHaveBeenCalledOnce()
  })
  it.each([undefined, null, {}, [], 'missing newline'])(
    'rejects malformed Worker text %j',
    async (text) => {
      const pending = run()
      const worker = await started.promise
      worker.send({ type: 'text', generation: worker.generation, text } as FromWorker)
      expect(await pending).toMatchObject({ shown: [], failure: { code: 'worker_lost' } })
      expect(worker.terminate).toHaveBeenCalledOnce()
    },
  )
  it('keeps explicit text, images and JSON in order and reports the original error once', async () => {
    const pending = execute(script, owner)
    const worker = await started.promise
    worker.send({
      type: 'text',
      generation: worker.generation,
      text: '# 分析 true null [1,2]\n',
    })
    worker.send({ type: 'text', generation: worker.generation, text: '\n' })
    const image = { type: 'image' as const, image: { id: 'preview' } }
    vi.mocked(host.dispatch).mockImplementationOnce(async (ctx) => {
      ctx.result.image(image)
      return { value: undefined }
    })
    worker.call('outputImage')
    await replied.promise
    worker.send({
      type: 'text',
      generation: worker.generation,
      text: '{"score":0.95}\n',
    })
    worker.finish({ failure: { code: 'js_error', message: '分析失败' } })
    worker.finish()
    const result = await pending
    expect(result.success).toBe(false)
    expect(result.attachIds).toEqual([image])
    const output = JSON.parse(result.output)
    expect(output).not.toHaveProperty('changes')
    expect(output.shown).toEqual([
      { type: 'text', text: '# 分析 true null [1,2]\n' },
      { type: 'text', text: '\n' },
      { type: 'image', attachmentIndex: 0 },
      { type: 'text', text: '{"score":0.95}\n' },
    ])
  })

  it('removes each execution timer and external listener before the next script', async () => {
    vi.useFakeTimers()
    const add = vi.spyOn(owner.signal, 'addEventListener')
    const remove = vi.spyOn(owner.signal, 'removeEventListener')
    for (let i = 0; i < 100; i++) {
      const pending = next()
      const worker = await started.promise
      worker.finish()
      expect(await pending).not.toHaveProperty('runtime')
      expect(vi.getTimerCount()).toBe(0)
      expect(remove.mock.calls[i]?.[1]).toBe(add.mock.calls[i]?.[1])
    }
    expect(add).toHaveBeenCalledTimes(100)
    expect(remove).toHaveBeenCalledTimes(100)
    expect(workers).toHaveLength(100)
    for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('accepts the current failure envelope without requiring shown or subcalls', async () => {
    const pending = run()
    const worker = await started.promise
    worker.finish({ failure })
    expect((await pending).failure).toEqual(failure)
  })

  it.each([
    { name: 'usage', result: { usage: { modules: [], mediaBytes: 0 } } },
    { name: 'full output', result: mixed },
    { name: 'full failure output', result: { ...mixed, failure } },
    ...Object.entries(invalidFailures).map(([name, failure]) => ({ name, result: { failure } })),
  ])(
    'closes a broken environment on malformed completion without replay ($name)',
    async ({ result }) => {
      const pending = run()
      const worker = await started.promise
      worker.finish(result as never)
      expect((await pending).failure?.code).toBe('worker_lost')
      expect(worker.terminate).toHaveBeenCalledOnce()
      expect(workers).toHaveLength(1)
    },
  )
})

describe('cancellation and failure races', () => {
  it('does not start a Worker when file preparation times out', async () => {
    vi.useFakeTimers()
    const warm = run()
    const worker = await started.promise
    worker.finish()
    await warm
    const gate = Promise.withResolvers<never>()
    const entered = Promise.withResolvers<void>()
    vi.mocked(host.prepare).mockImplementationOnce(() => {
      entered.resolve()
      return gate.promise
    })
    const pending = execute({ ...script, timeoutMs: 50 }, owner)
    await entered.promise
    vi.advanceTimersByTime(50)
    gate.reject(Error('late preparation failure'))
    expect(JSON.parse((await pending).output)).toMatchObject({
      failure: { code: 'timeout' },
    })
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(worker.sent).toHaveLength(1)
    const resumed = next()
    const fresh = await started.promise
    expect(fresh).not.toBe(worker)
    fresh.finish()
    expect(await resumed).not.toHaveProperty('runtime')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('closes on send failure and starts a fresh Worker for the next script', async () => {
    vi.spyOn(FakeWorker.prototype, 'postMessage').mockImplementationOnce(() => {
      throw Error('failed to post')
    })
    expect(await run()).toMatchObject({
      failure: { code: 'worker_lost' },
    })
    expect(workers[0]!.terminate).toHaveBeenCalledOnce()
    const pending = next()
    const fresh = await started.promise
    fresh.finish()
    expect(await pending).not.toHaveProperty('runtime')
  })

  it('terminates synchronously, releases the old environment and rejects late reads and messages', async () => {
    vi.useFakeTimers()
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    vi.mocked(host.dispatch).mockImplementationOnce(async (ctx) => {
      const table = ctx.snapshots
      const ref = table.allocate()
      table.scenes.set(ref, 1)
      entered.resolve()
      await gate.promise
      return { value: {}, ref }
    })
    const pending = run()
    const worker = await started.promise
    const old = worker.onmessage!
    const oldError = worker.onerror!
    const table = execution.snapshots
    const dispose = vi.fn()
    await execution.resources.register(
      'writer',
      'fs.createVideo',
      {} as never,
      dispose,
      execution.assertActive,
    )
    table.scenes.set(table.allocate(), 1)
    worker.send({
      type: 'text',
      generation: worker.generation,
      text: 'before\n',
    })
    worker.call()
    await entered.promise
    controller.abort()
    controller.abort()
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(worker.onmessage).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    execution.result.text('late host callback\n')
    execution.result.image({ type: 'image', image: { id: 'late' } })
    expect(await pending).toMatchObject({
      failure: { code: 'cancelled' },
      shown: [{ text: 'before\n' }],
    })
    expect(dispose).toHaveBeenCalledOnce()
    expect(table.scenes.size).toBe(0)
    const fresh = next()
    const other = await started.promise
    expect(other).not.toBe(worker)
    expect(execution.snapshots).not.toBe(table)
    const current = execution.snapshots
    current.scenes.set(1, 3)
    old({ data: { type: 'text', generation: other.generation, text: 'late\n' } })
    old({ data: { type: 'done', generation: other.generation, result: {} } })
    oldError()
    expect(current.scenes.get(1)).toBe(3)
    other.call()
    gate.resolve()
    await replied.promise
    other.finish()
    const output = await fresh
    expect(output.failure).toBeUndefined()
    expect(host.dispatch).toHaveBeenCalledTimes(2)
    expect(worker.sent.map((m) => m.type)).toEqual(['run'])
    expect(other.sent.at(-1)).toEqual({
      type: 'reply',
      generation: other.generation,
      id: 1,
      response: { value: 1 },
    })
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['cancelled', 'timeout', 'worker_lost'] as const)(
    'kills the Worker on %s but waits for a write and resource cleanup before releasing the session',
    async (reason) => {
      vi.useFakeTimers()
      const gate = Promise.withResolvers<void>()
      const entered = Promise.withResolvers<void>()
      const releasing = Promise.withResolvers<void>()
      const cleaned = Promise.withResolvers<void>()
      const release = vi.fn(() => {
        releasing.resolve()
        return cleaned.promise
      })
      vi.mocked(host.dispatch).mockImplementationOnce(async (ctx) => {
        await ctx.resources.register(
          'writer',
          'fs.createVideo',
          {} as never,
          release,
          ctx.assertActive,
        )
        entered.resolve()
        if (reason === 'cancelled') controller.abort()
        await gate.promise
        throw Error('late write failure')
      })
      const pending = run()
      const worker = await started.promise
      const error = worker.onerror!
      worker.call('fs.write')
      await entered.promise
      if (reason === 'timeout') vi.advanceTimersByTime(120000)
      if (reason === 'worker_lost') error()
      expect(worker.terminate).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
      controller.abort()
      error()
      expect(release).not.toHaveBeenCalled()
      gate.resolve()
      await releasing.promise
      cleaned.resolve()
      expect(await pending).toMatchObject({
        failure: { code: reason },
      })
      expect(release).toHaveBeenCalledOnce()
      expect(worker.terminate).toHaveBeenCalledOnce()
      const fresh = next()
      const other = await started.promise
      expect(other).not.toBe(worker)
      other.finish()
      expect(await fresh).not.toHaveProperty('runtime')
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('keeps timeout when disposal and cleanup failure race the deadline', async () => {
    vi.useFakeTimers()
    const remove = vi.spyOn(owner.signal, 'removeEventListener')
    const add = vi.spyOn(owner.signal, 'addEventListener')
    const pending = run()
    const worker = await started.promise
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await execution.resources.register(
      'writer',
      'fs.createVideo',
      {} as never,
      async () => {
        throw Error('broken')
      },
      () => {},
    )
    vi.advanceTimersByTime(120000)
    expect(worker.terminate).toHaveBeenCalledOnce()
    controller.abort()
    expect(await pending).toMatchObject({
      failure: { code: 'timeout' },
    })
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    expect(remove.mock.calls[0]?.[1]).toBe(add.mock.calls[0]?.[1])
    expect(warn).toHaveBeenCalledOnce()
  })

  it.each(['timeout', 'cancelled', 'worker_lost', 'workspace_changed'] as const)(
    'never reuses a Worker that incorrectly marks %s as recoverable',
    async (code) => {
      const pending = run()
      const worker = await started.promise
      worker.finish({ failure: { code, message: 'inconsistent' } })
      expect(await pending).toMatchObject({ failure: { code } })
      expect(worker.terminate).toHaveBeenCalledOnce()
    },
  )

  it('treats done at the deadline as a timeout even when the timer has not fired', async () => {
    vi.useFakeTimers()
    const pending = run()
    const worker = await started.promise
    const [request] = worker.sent
    if (request?.type !== 'run') throw Error('未收到执行请求')
    vi.setSystemTime(request.input.deadline)
    worker.finish()
    expect(await pending).toMatchObject({
      failure: { code: 'timeout' },
    })
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('refuses a request cancelled before dispatch and preserves the first stop reason', async () => {
    vi.useFakeTimers()
    const pending = run()
    const worker = await started.promise
    worker.call('fs.write')
    controller.abort()
    worker.finish({ failure: { code: 'timeout', message: 'late' } })
    expect(await pending).toMatchObject({
      failure: { code: 'cancelled' },
    })
    expect(host.dispatch).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rechecks the workspace before a queued timeline operation starts', async () => {
    const pending = run()
    const worker = await started.promise
    worker.call('timeline.addTrack')
    execution.workspace.assertActive = () => {
      throw Error('stale')
    }
    expect(await pending).toMatchObject({
      failure: { code: 'workspace_changed' },
    })
    expect(host.dispatch).not.toHaveBeenCalled()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })
})

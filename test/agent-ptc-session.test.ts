import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computed } from 'vue'
import { PtcSession } from '@/core/agent/ptc/runtime/session'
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
  finish(result: Completion = { closed: false }) {
    this.send({ type: 'done', generation: this.generation, result })
  }
}
let workers: FakeWorker[]
let session: PtcSession
let owner: Parameters<PtcSession['execute']>[1]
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
const script = { script: 'state.n=1', description: 'test' }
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
      return { source: script.script, capabilities: capabilities(), file: undefined }
    }),
    dispatch: vi.fn(async () => ({ value: 1 })),
    isIsolatedRead: (name) => name === 'fs.readText',
  }
  load = vi.fn(async () => host)
  session = new PtcSession(() => true, load)
})
afterEach(() => {
  session.dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function run(tool = owner): Promise<RunOutput> {
  const result = await session.execute(script, tool)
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

it('excludes reentry before loading and ignores obsolete workers, generations and snapshot releases', async () => {
  const first = run()
  expect(await run()).toMatchObject({ failure: { code: 'runtime_busy' } })
  const worker = await started.promise
  expect(capture).toHaveBeenCalledOnce()
  expect(worker.sent[0]).toMatchObject({
    type: 'run',
    generation: 1,
    input: { executionCount: 1, capabilities: capabilities() },
  })
  expect(JSON.stringify(worker.sent)).not.toContain('"pages"')
  const old = worker.onmessage!
  const snapshots = execution.session.snapshots
  snapshots.scenes.set(1, 2)
  worker.finish()
  expect(await first).toMatchObject({ runtime: { state: 'ready', executionCount: 1 } })
  const second = next()
  await started.promise
  worker.send({ type: 'text', generation: 1, shown: [{ type: 'text', text: 'late' }] })
  worker.send({ type: 'done', generation: 1, result: { closed: false } })
  worker.send({ type: 'release', generation: 1, refs: [1] })
  expect(snapshots.scenes.get(1)).toBe(2)
  worker.onerror!()
  expect(await second).toMatchObject({
    runtime: { state: 'closed', executionCount: 2 },
    failure: { code: 'worker_lost' },
    shown: [],
  })
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(workers).toHaveLength(1)
  const third = next()
  const fresh = await started.promise
  old({
    data: { type: 'call', generation: 3, id: 1, request: { name: 'fs.write', args: [], refs: [] } },
  })
  expect(host.dispatch).not.toHaveBeenCalled()
  expect(execution.session.snapshots).not.toBe(snapshots)
  expect(fresh.generation).toBe(3)
  fresh.finish()
  expect(await third).toMatchObject({ runtime: { state: 'ready', executionCount: 1 } })
  for (const other of [{ userId: 'other' }, { sessionId: 'other' }]) {
    expect(await run({ ...owner, ...other })).toMatchObject({
      failure: { code: 'workspace_changed' },
    })
  }
  session.dispose()
  session.dispose()
  expect(fresh.terminate).toHaveBeenCalledOnce()
  expect(await run()).toMatchObject({ failure: { code: 'workspace_changed' } })
})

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
    runtime: { state: 'closed' },
  })
  expect(worker.terminate).toHaveBeenCalledOnce()
  const fresh = next()
  const nextWorker = await started.promise
  expect(nextWorker).not.toBe(worker)
  nextWorker.finish()
  expect((await fresh).runtime.executionCount).toBe(1)
})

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
    const pending = session.execute(
      phase === 'file' ? { ...script, mode: 'file', script: '/a.js' } : script,
      owner,
    )
    try {
      await entered.promise
      controller.abort()
      expect(JSON.parse((await pending).output)).toMatchObject({
        runtime: { executionCount: 0, state: 'uninitialized' },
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
  const pending = session.execute({ ...script, timeoutMs: 10 }, owner)
  vi.advanceTimersByTime(10)
  expect(JSON.parse((await pending).output)).toMatchObject({
    runtime: { state: 'uninitialized', executionCount: 0 },
    failure: { code: 'timeout' },
  })
  gate.resolve(host)
  controller.abort()
  expect((await run()).failure?.code).toBe('cancelled')
  expect(load).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  expect(workers).toHaveLength(0)
})

it('rejects failed file preparation without falling back to raw or dropping a healthy environment', async () => {
  const file = { ...script, mode: 'file' as const, script: '/a.js' }
  const deny = () =>
    vi.mocked(host.prepare).mockRejectedValueOnce(new PtcError('unavailable', 'denied'))
  deny()
  expect(JSON.parse((await session.execute(file, owner)).output)).toMatchObject({
    runtime: { state: 'uninitialized', executionCount: 0 },
    failure: { code: 'unavailable' },
  })
  expect(workers).toHaveLength(0)
  const ok = next()
  const worker = await started.promise
  worker.finish()
  await ok
  deny()
  expect(JSON.parse((await session.execute(file, owner)).output)).toMatchObject({
    runtime: { state: 'ready', executionCount: 1 },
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
      expect((await run()).failure?.code).toBe('runtime_busy')
      worker.finish()
      if (name === 'fs.write') {
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(finished).toBe(false)
        expect((await run()).failure?.code).toBe('runtime_busy')
      } else expect((await pending).failure?.code).toBe('cancelled')
    } finally {
      gate.resolve()
    }
    expect((await pending).failure?.code).toBe('cancelled')
    expect(worker.sent).toHaveLength(1)
    expect((await pending).runtime.state).toBe('closed')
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
    if (reason === 'future') worker.send({ type: 'done', generation: 2, result: { closed: false } })
    expect((await pending).failure?.code).toBe('worker_lost')
    expect(worker.terminate).toHaveBeenCalledOnce()
  },
)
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
  expect(worker.terminate).not.toHaveBeenCalled()
  expect((await run()).failure?.code).toBe('runtime_busy')
  gate.resolve()
  const completed = await pending
  expect(completed.failure).toBeUndefined()
  expect(completed.runtime.state).toBe('ready')
  const following = next()
  expect(await started.promise).toBe(worker)
  worker.finish()
  expect((await following).runtime.executionCount).toBe(2)
})

it('retains the first result if cancellation and worker loss follow done during cleanup', async () => {
  const pending = run()
  const worker = await started.promise
  worker.send({ type: 'text', generation: 1, shown: [{ type: 'text', text: 'done' }] })
  const release = vi.fn(async () => {
    worker.onerror!()
  })
  await execution.resources.register('writer', 'fs.createVideo', {} as never, release, () => {})
  worker.finish()
  controller.abort()
  const result = await pending
  expect(result.failure).toBeUndefined()
  expect(result).toMatchObject({
    runtime: { state: 'closed', executionCount: 1 },
    shown: [{ text: 'done\n' }],
  })
  expect(release).toHaveBeenCalledOnce()
  expect(session.captureInput()).toBeUndefined()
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
    expect(() => resources.get('mask', 'fs.createVideo', id)).toThrow()
    expect(() => resources.get('writer', 'fs.write', id)).toThrow()
  }
  worker.finish({ closed: false, failure: { code: 'js_error', message: 'original' } })
  expect(await pending).toMatchObject({
    failure: { message: 'original' },
    runtime: { state: 'closed' },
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
it('updates reactive memory, reports idle loss once and does not silently replay a stale model request', async () => {
  const live = computed(() => session.memory)
  const result = run()
  const worker = await started.promise
  worker.finish({ closed: false, usage: { modules: [], jsBytes: 123, mediaBytes: 456 } })
  await result
  expect(live.value).toEqual({ jsBytes: 123, mediaBytes: 456 })
  const lost = worker.onerror!
  lost()
  expect(live.value).toBeUndefined()
  expect(session.captureInput()).toBe('reset')
  expect(session.captureInput()).toBeUndefined()
  const second = next()
  const fresh = await started.promise
  lost()
  fresh.finish()
  expect((await second).runtime.executionCount).toBe(1)
  fresh.onerror!()
  expect(await run()).toMatchObject({
    failure: { code: 'worker_lost' },
    runtime: { state: 'closed' },
  })
  expect(workers).toHaveLength(2)
  expect(session.captureInput()).toBeUndefined()
})
it('disposes active work once and permanently rejects new executions', async () => {
  const active = run()
  const worker = await started.promise
  session.dispose()
  session.dispose()
  expect((await active).failure?.code).toBe('cancelled')
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect((await run()).failure?.code).toBe('workspace_changed')
  expect(workers).toHaveLength(1)
})

it('keeps explicit text, images and JSON in order and reports the original error once', async () => {
  const pending = session.execute(script, owner)
  const worker = await started.promise
  worker.send({
    type: 'text',
    generation: 1,
    shown: [
      { type: 'text', text: '# 分析' },
      { type: 'json', value: true },
      { type: 'json', value: null },
      { type: 'json', value: [1, 2] },
    ],
  })
  worker.send({ type: 'text', generation: 1, shown: [] })
  const image = { type: 'image' as const, image: { id: 'preview' } }
  vi.mocked(host.dispatch).mockImplementationOnce(async (ctx) => {
    ctx.result.image(image)
    return { value: undefined }
  })
  worker.call('outputImage')
  await replied.promise
  worker.send({ type: 'text', generation: 1, shown: [{ type: 'json', value: { score: 0.95 } }] })
  worker.finish({ closed: false, failure: { code: 'js_error', message: '分析失败' } })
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
    expect((await pending).runtime.executionCount).toBe(i + 1)
    expect(vi.getTimerCount()).toBe(0)
    expect(remove.mock.calls[i]?.[1]).toBe(add.mock.calls[i]?.[1])
  }
  expect(add).toHaveBeenCalledTimes(100)
  expect(remove).toHaveBeenCalledTimes(100)
  expect(workers).toHaveLength(1)
})

it('closes a broken environment on malformed completion without replay', async () => {
  const pending = run()
  const worker = await started.promise
  worker.finish({ closed: false, usage: { modules: [], mediaBytes: -1 } })
  expect((await pending).failure?.code).toBe('worker_lost')
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(workers).toHaveLength(1)
})

it.each(['load', 'file', 'probe'])(
  'preserves a healthy environment when stopping during %s',
  async (phase) => {
    const first = run()
    const worker = await started.promise
    worker.finish({ closed: false, usage: { jsBytes: 120, mediaBytes: 5, modules: [] } })
    await first
    const previous = execution
    const gate = Promise.withResolvers<never>()
    const entered = Promise.withResolvers<void>()
    const wait = () => {
      entered.resolve()
      return gate.promise
    }
    if (phase === 'load') load.mockImplementationOnce(wait)
    else vi.mocked(host.prepare).mockImplementationOnce(wait)
    const pending = session.execute(
      phase === 'file' ? { ...script, script: '/a.js', mode: 'file' } : script,
      owner,
    )
    await entered.promise
    controller.abort()
    controller.abort()
    expect(JSON.parse((await pending).output)).toMatchObject({
      failure: { code: 'cancelled' },
      runtime: { state: 'ready', executionCount: 1 },
    })
    expect(session.captureInput()).toEqual({ jsBytes: 120, mediaBytes: 5 })
    expect(worker.sent).toHaveLength(1)
    gate.reject(Error('late'))
    const resumed = next()
    expect(await started.promise).toBe(worker)
    expect(execution.signal).not.toBe(previous.signal)
    expect(execution.signal.aborted).toBe(false)
    worker.finish()
    expect((await resumed).runtime.executionCount).toBe(2)
  },
)

it('retains healthy state when the preparation deadline expires before run', async () => {
  vi.useFakeTimers()
  const warm = run()
  const worker = await started.promise
  worker.finish({ closed: false, usage: { jsBytes: 456, mediaBytes: 1, modules: [] } })
  await warm
  const gate = Promise.withResolvers<never>()
  const entered = Promise.withResolvers<void>()
  vi.mocked(host.prepare).mockImplementationOnce(() => {
    entered.resolve()
    return gate.promise
  })
  const pending = session.execute({ ...script, timeoutMs: 50 }, owner)
  await entered.promise
  vi.advanceTimersByTime(50)
  gate.reject(Error('late preparation failure'))
  expect(JSON.parse((await pending).output)).toMatchObject({
    failure: { code: 'timeout' },
    runtime: { state: 'ready', executionCount: 1 },
  })
  expect(session.memory).toEqual({ jsBytes: 456, mediaBytes: 1 })
  expect(worker.terminate).not.toHaveBeenCalled()
  expect(worker.sent).toHaveLength(1)
  const resumed = next()
  expect(await started.promise).toBe(worker)
  worker.finish()
  expect((await resumed).runtime.executionCount).toBe(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('does not count a script when sending run fails and resets the next environment', async () => {
  vi.spyOn(FakeWorker.prototype, 'postMessage').mockImplementationOnce(() => {
    throw Error('failed to post')
  })
  expect(await run()).toMatchObject({
    failure: { code: 'worker_lost' },
    runtime: { state: 'uninitialized', executionCount: 0 },
  })
  expect(workers[0]!.terminate).toHaveBeenCalledOnce()
  const pending = next()
  const fresh = await started.promise
  fresh.finish()
  expect((await pending).runtime.executionCount).toBe(1)
})

it('terminates synchronously, releases the old environment and rejects late reads and messages', async () => {
  vi.useFakeTimers()
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  vi.mocked(host.dispatch).mockImplementationOnce(async (ctx) => {
    const table = ctx.session.snapshots
    const ref = table.allocate()
    table.scenes.set(ref, 1)
    entered.resolve()
    await gate.promise
    return { value: {}, ref }
  })
  const first = run()
  const worker = await started.promise
  worker.finish({ closed: false, usage: { jsBytes: 123, mediaBytes: 456, modules: [] } })
  await first
  const pending = next()
  expect(await started.promise).toBe(worker)
  const old = worker.onmessage!
  const oldError = worker.onerror!
  const table = execution.session.snapshots
  const dispose = vi.fn()
  execution.session.analysis.engine = { dispose } as never
  table.scenes.set(table.allocate(), 1)
  worker.send({ type: 'text', generation: 2, shown: [{ type: 'text', text: 'before' }] })
  worker.call()
  await entered.promise
  controller.abort()
  controller.abort()
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(worker.onmessage).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  execution.result.text([{ type: 'text', text: 'late host callback' }])
  execution.result.image({ type: 'image', image: { id: 'late' } })
  expect(await pending).toMatchObject({
    failure: { code: 'cancelled' },
    runtime: { state: 'closed', executionCount: 2 },
    shown: [{ text: 'before\n' }],
  })
  expect(session.captureInput()).toBeUndefined()
  expect(dispose).toHaveBeenCalledOnce()
  expect(table.scenes.size).toBe(0)
  const fresh = next()
  const other = await started.promise
  expect(other).not.toBe(worker)
  expect(execution.session.snapshots).not.toBe(table)
  const current = execution.session.snapshots
  current.scenes.set(1, 3)
  old({ data: { type: 'release', generation: 3, refs: [1] } })
  old({ data: { type: 'done', generation: 3, result: { closed: false } } })
  oldError()
  expect(current.scenes.get(1)).toBe(3)
  other.call()
  gate.resolve()
  await replied.promise
  other.finish()
  const output = await fresh
  expect(output.runtime).toMatchObject({ state: 'ready', executionCount: 1 })
  expect(output.failure).toBeUndefined()
  expect(host.dispatch).toHaveBeenCalledTimes(2)
  expect(worker.sent.map((m) => m.type)).toEqual(['run', 'run'])
  expect(other.sent.at(-1)).toEqual({ type: 'reply', generation: 3, id: 1, response: { value: 1 } })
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
    expect((await run()).failure?.code).toBe('runtime_busy')
    expect(release).not.toHaveBeenCalled()
    gate.resolve()
    await releasing.promise
    expect((await run()).failure?.code).toBe('runtime_busy')
    cleaned.resolve()
    expect(await pending).toMatchObject({
      failure: { code: reason },
      runtime: { state: 'closed' },
    })
    expect(release).toHaveBeenCalledOnce()
    expect(worker.terminate).toHaveBeenCalledOnce()
    const fresh = next()
    const other = await started.promise
    expect(other).not.toBe(worker)
    other.finish()
    expect((await fresh).runtime.executionCount).toBe(1)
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
  session.dispose()
  controller.abort()
  expect(await pending).toMatchObject({
    failure: { code: 'timeout' },
    runtime: { state: 'closed' },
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
    worker.finish({ closed: false, failure: { code, message: 'inconsistent' } })
    expect(await pending).toMatchObject({ failure: { code }, runtime: { state: 'closed' } })
    expect(worker.terminate).toHaveBeenCalledOnce()
  },
)

it('treats done at the deadline as a timeout even when the timer has not fired', async () => {
  vi.useFakeTimers()
  const pending = run()
  const worker = await started.promise
  vi.setSystemTime(execution.deadline)
  worker.finish()
  expect(await pending).toMatchObject({
    failure: { code: 'timeout' },
    runtime: { state: 'closed' },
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
  worker.finish({ closed: false, failure: { code: 'timeout', message: 'late' } })
  expect(await pending).toMatchObject({
    failure: { code: 'cancelled' },
    runtime: { state: 'closed' },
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
    runtime: { state: 'closed' },
  })
  expect(host.dispatch).not.toHaveBeenCalled()
  expect(worker.terminate).toHaveBeenCalledOnce()
})

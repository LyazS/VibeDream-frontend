import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computed } from 'vue'
import { PtcTurn } from '@/core/agent/ptc/turn'
import type { FromWorker, HostMethod, ToWorker } from '@/core/agent/ptc/protocol'
import type { RunOutput } from '@/core/agent/ptc/sdk.generated'
import type * as dispatch from '@/core/agent/ptc/dispatch'
import { createDispatcher } from '@/core/agent/ptc/dispatch'
import { PtcError, sdkHelp } from '@/core/agent/ptc/protocol'

vi.mock('@/core/agent/ptc/editing', () => ({ createSnapshots: () => ({}) }))
vi.mock('@/core/agent/ptc/dispatch', () => ({ createDispatcher: vi.fn() }))
vi.mock('@/core/unifiedStore', () => ({
  useUnifiedStore: () => ({
    projectId: 'p',
    captureLibraryContext: () => ({ assertActive: vi.fn() }),
  }),
}))
vi.mock('@/core/agent/ptc/media', () => ({ outputImage: vi.fn() }))
vi.mock('@/core/agent/ptc/files', () => ({
  asFailure: (e: Error) => e,
  createFiles: () => ({ close: vi.fn() }),
}))

class FakeWorker {
  onmessage?: (event: { data: FromWorker }) => void
  onerror?: () => void
  terminate = vi.fn()
  sent: ToWorker[] = []
  constructor() {
    workers.push(this)
  }
  postMessage(data: ToWorker) {
    this.sent.push(data)
  }
  finish(generation: number) {
    this.onmessage?.({ data: { type: 'done', generation, result: { closed: false } } })
  }
}
let workers: FakeWorker[]
let turn: PtcTurn
let context: Parameters<PtcTurn['execute']>[1]
let dispatcher: ReturnType<typeof createDispatcher>
beforeEach(() => {
  workers = []
  vi.stubGlobal('Worker', FakeWorker)
  turn = new PtcTurn(() => true)
  context = {
    projectId: 'p',
    userId: 'u',
    modelCallId: 'm',
    sessionId: 's',
    toolCallId: 't',
    signal: new AbortController().signal,
    isCurrent: () => true,
  }
  dispatcher = {
    invalidated: undefined,
    call: vi.fn(),
    script: vi.fn(),
    attachments: [],
    close: vi.fn(),
    assertActive: vi.fn(),
    prepare: async () => sdkHelp(() => true),
  }
  vi.mocked(createDispatcher).mockReturnValue(dispatcher)
})
afterEach(() => {
  turn.dispose()
  vi.unstubAllGlobals()
})
async function run(owner = context): Promise<RunOutput> {
  const result = await turn.execute({ script: 'outputText(1)', description: 'test' }, owner)
  return JSON.parse(result.output)
}

it('rejects reentry and messages from older generations or another worker and never replays lost scripts', async () => {
  const first = run()
  await Promise.resolve()
  const worker = workers[0]
  expect(await run()).toMatchObject({ failure: { code: 'runtime_busy' } })
  worker.finish(1)
  expect(await first).toMatchObject({ runtime: { executionCount: 1, state: 'ready' } })
  const second = run()
  await Promise.resolve()
  const old = worker.onmessage!
  worker.onmessage!({
    data: { generation: 1, type: 'text', shown: [{ type: 'text', text: 'late' }] },
  })
  worker.finish(1)
  worker.onerror!()
  expect(await second).toMatchObject({
    runtime: { executionCount: 2, state: 'closed' },
    failure: { code: 'worker_lost' },
    shown: [],
  })
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(workers).toHaveLength(1)
  const third = run()
  await Promise.resolve()
  old({
    data: { generation: 2, type: 'call', id: 1, request: { name: 'fs.write', args: [], refs: [] } },
  })
  workers[1].finish(3)
  expect(await third).toMatchObject({ runtime: { executionCount: 1, state: 'ready' } })
  expect(dispatcher.call).not.toHaveBeenCalled()
  expect(await run({ ...context, userId: 'another' })).toMatchObject({
    failure: { code: 'workspace_changed' },
  })
  turn.dispose()
  turn.dispose()
  expect(workers[1].sent.filter((message) => message.type === 'close')).toHaveLength(1)
})

it('waits for a committed edit even if cancellation terminates the worker first', async () => {
  const abort = new AbortController()
  const gate = Promise.withResolvers<void>()
  let ended = false
  vi.mocked(createDispatcher).mockImplementationOnce((ctx, output) => ({
    ...dispatcher,
    async call() {
      await gate.promise
      expect(ctx.signal.aborted).toBe(true)
      output.changes.push({ tool: 'fs.write', summary: 'saved', undoable: false })
      return { value: {} }
    },
  }))
  const result = run({ ...context, signal: abort.signal }).then((r) => {
    ended = true
    return r
  })
  await Promise.resolve()
  const worker = workers[0]
  worker.onmessage!({
    data: {
      generation: 1,
      type: 'call',
      id: 1,
      request: { name: 'fs.write', args: ['/x.txt', 'a'], refs: [] },
    },
  })
  abort.abort()
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(ended).toBe(false)
  expect(worker.terminate).toHaveBeenCalledOnce()
  gate.resolve()
  expect(await result).toMatchObject({
    failure: { code: 'cancelled' },
    changes: [{ summary: 'saved' }],
  })
  expect(worker.sent).toHaveLength(1)
  expect(dispatcher.close).toHaveBeenCalledOnce()
})

it('does not start a worker or fall back to raw when script access fails', async () => {
  vi.mocked(dispatcher.script).mockRejectedValue(new PtcError('unavailable', 'denied'))
  const result = await turn.execute(
    { script: '/package/main.js', mode: 'file', description: 'test' },
    context,
  )
  expect(JSON.parse(result.output)).toMatchObject({
    runtime: { state: 'uninitialized', executionCount: 0 },
    failure: { code: 'unavailable' },
  })
  expect(workers).toHaveLength(0)
  expect(turn.memory).toBeUndefined()
})

it('does not report a reset when preparation times out before the first worker starts', async () => {
  vi.mocked(createDispatcher).mockImplementationOnce((ctx) => ({
    ...dispatcher,
    prepare: () =>
      new Promise((_, reject) => {
        ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true })
      }),
  }))
  vi.useFakeTimers()
  try {
    const pending = run()
    await vi.runOnlyPendingTimersAsync()
    expect(await pending).toMatchObject({
      runtime: { state: 'uninitialized', executionCount: 0 },
      failure: { code: 'timeout' },
    })
    expect(workers).toHaveLength(0)
    expect(turn.captureInput()).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('reports a reset without losing completed output when the worker exits during cleanup', async () => {
  vi.mocked(dispatcher.close).mockImplementationOnce(async () => workers[0]!.onerror!())
  const first = run()
  await Promise.resolve()
  workers[0]!.onmessage!({
    data: { type: 'text', generation: 1, shown: [{ type: 'text', text: 'done' }] },
  })
  workers[0]!.finish(1)
  const result = await first
  expect(result.failure).toBeUndefined()
  expect(result).toMatchObject({
    runtime: { state: 'closed', executionCount: 1 },
    shown: [{ type: 'text', text: 'done\n' }],
    changes: [],
  })
  expect(turn.captureInput()).toBeUndefined()
})

it('tracks live memory until idle worker loss and ignores stale errors after replacement', async () => {
  const live = computed(() => turn.memory)
  expect(live.value).toBeUndefined()
  const first = run()
  await Promise.resolve()
  const worker = workers[0]!
  worker.onmessage!({
    data: {
      type: 'done',
      generation: 1,
      result: { closed: false, usage: { jsBytes: 123, mediaBytes: 456, modules: [] } },
    },
  })
  await first
  expect(live.value).toEqual({ jsBytes: 123, mediaBytes: 456 })
  const lost = worker.onerror!
  lost()
  expect(live.value).toBeUndefined()
  expect(turn.captureInput()).toBe('reset')
  expect(turn.captureInput()).toBeUndefined()
  expect(worker.terminate).toHaveBeenCalledOnce()
  const next = run()
  await Promise.resolve()
  lost()
  workers[1]!.finish(2)
  expect(await next).toMatchObject({ runtime: { state: 'ready', executionCount: 1 } })
  workers[1]!.onerror!()
  expect(await run()).toMatchObject({
    runtime: { state: 'closed' },
    failure: { code: 'worker_lost' },
    changes: [],
  })
  expect(workers).toHaveLength(2)
  expect(turn.captureInput()).toBeUndefined()
})

it('rejects unknown SDK requests, legacy tools and model entry points before business logic', async () => {
  const real = await vi.importActual<typeof dispatch>('@/core/agent/ptc/dispatch')
  const output: RunOutput = {
    runtime: { state: 'ready', executionCount: 1 },
    shown: [],
    subcalls: { succeeded: 0, failed: 0 },
    changes: [],
  }
  const { createSnapshots } = await import('@/core/agent/ptc/editing')
  const host = real.createDispatcher(context, output, createSnapshots(), () => true)
  const names = [
    'unknown',
    'split_clip',
    'run_js',
    'ask_user',
    'constructor',
    '__proto__',
    'text',
    'image',
    'outputText',
    'help',
  ]
  for (const name of names) {
    expect(await host.call({ name: name as HostMethod, args: [], refs: [] })).toMatchObject({
      error: { code: 'unavailable', tool: name },
    })
  }
  expect(output.subcalls).toEqual({ succeeded: 0, failed: names.length })
  expect(output.changes).toEqual([])
  await host.close()
})

it('reports only available encoder formats in this invocation', () => {
  const limited = sdkHelp(() => true, { image: [], video: [] })
  expect(limited.pages['fs.write']).not.toContain('value: DisplayImage')
  expect(limited.pages['fs.createVideo']).toBeUndefined()
  expect(limited.pages.fs).not.toContain('fs.createVideo')
  const subset = sdkHelp(() => true, { image: ['media.webp'], video: ['media.mp4'] })
  expect(subset.pages['fs.write']).toContain('media.webp')
  expect(subset.pages['fs.write']).not.toContain('media.jpg')
  expect(subset.pages['fs.createVideo']).toBeUndefined()
})

it('formats each text once and keeps completed previews when a later statement fails', async () => {
  const pending = turn.execute({ script: 'outputText()', description: '测试' }, context)
  await Promise.resolve()
  const send = (data: FromWorker) => workers[0]!.onmessage!({ data })
  send({
    type: 'text',
    generation: 1,
    shown: [
      { type: 'text', text: '# 分析' },
      { type: 'json', value: true },
      { type: 'json', value: null },
      { type: 'json', value: [1, 2] },
    ],
  })
  send({ type: 'text', generation: 1, shown: [] })
  const output = vi.mocked(createDispatcher).mock.calls.at(-1)![1]
  output.shown.push({ type: 'image', attachmentIndex: 0 })
  dispatcher.attachments.push({ type: 'image', image: { id: 'preview' } })
  send({ type: 'text', generation: 1, shown: [{ type: 'json', value: { score: 0.95 } }] })
  send({
    type: 'done',
    generation: 1,
    result: { closed: false, failure: { code: 'js_error', message: '分析失败' } },
  })
  const result = await pending
  expect(result.success).toBe(false)
  expect(result.attachIds).toEqual(dispatcher.attachments)
  expect(JSON.parse(result.output).shown).toEqual([
    { type: 'text', text: '# 分析 true null [1,2]\n' },
    { type: 'text', text: '\n' },
    { type: 'image', attachmentIndex: 0 },
    { type: 'text', text: '{"score":0.95}\n' },
  ])
})

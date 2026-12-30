import { capabilities } from './fixtures/ptc'
import { expect, it, vi } from 'vitest'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import { newQuickJSAsyncWASMModuleFromVariant } from 'quickjs-emscripten-core'
import { MiB, jsHeapLimit } from '@/core/agent/ptc/shared/memory'
import type { Request, ToWorker } from '@/core/agent/ptc/shared/protocol'
import { createVm } from '@/core/agent/ptc/worker/vm'

it('charges retained buffers across PTC runs and an Asyncify host call', async () => {
  const host = vi.fn(async (req: Request) => {
    await Promise.resolve()
    return { value: { id: req.args[0] }, ref: 42 }
  })
  const emit = vi.fn()
  let serial = 0
  const vm = await createVm(host, emit)
  const run = (source: string) =>
    vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source,
      options: {},
      filename: '@raw',
      deadline: Date.now() + 5000,
    })
  try {
    expect(await run('state.a = new Uint8Array(48 * 1024 ** 2); state.a[0] = 77')).toEqual({
      closed: false,
    })
    expect(vm.usage().jsBytes).toBeGreaterThan(48 * MiB)
    expect(
      await run(`
        outputText(clip.get("x").id, state.a[0])
        state.b = new ArrayBuffer(20 * 1024 ** 2)
      `),
    ).toMatchObject({ closed: true, failure: { code: 'memory_exceeded' } })
    expect(host).toHaveBeenCalledOnce()
    expect(emit).toHaveBeenCalledWith([
      { type: 'text', text: 'x' },
      { type: 'json', value: 77 },
    ])
    expect(vm.usage().jsBytes).toBeLessThanOrEqual(jsHeapLimit)
  } finally {
    vm.dispose()
  }
})

it('allows the guest to catch OOM, free retained buffers and allocate again', async () => {
  const emit = vi.fn()
  let serial = 0
  const vm = await createVm(vi.fn(), emit)
  const run = (source: string) =>
    vm.run({
      executionCount: ++serial,
      capabilities: capabilities(),
      source,
      options: {},
      filename: '@raw',
      deadline: Date.now() + 5000,
    })
  try {
    expect(
      await run(`
        state.a = new ArrayBuffer(48 * 1024 ** 2)
        try { state.b = new ArrayBuffer(20 * 1024 ** 2) }
        catch (e) { outputText(e.name, e.message) }
        delete state.a
      `),
    ).toEqual({ closed: false })
    expect(emit).toHaveBeenCalledWith([
      { type: 'text', text: 'InternalError' },
      { type: 'text', text: 'out of memory' },
    ])
    expect(vm.usage().jsBytes).toBeLessThan(16 * MiB)
    expect(
      await run('state.a = new ArrayBuffer(48 * 1024 ** 2); outputText(debug.memory().jsBytes)'),
    ).toEqual({ closed: false })
    expect(emit.mock.lastCall?.[0][0].value).toBeGreaterThan(48 * MiB)
  } finally {
    vm.dispose()
  }
})

it('uses the reserve to report OOM without charging diagnostics to it', async () => {
  const wasm = await newQuickJSAsyncWASMModuleFromVariant(RELEASE_ASYNC)
  const runtime = wasm.newRuntime()
  const limit = 4 * MiB
  runtime.setMemoryLimit(limit)
  const ctx = runtime.newContext()
  const readStats = () => runtime.computeMemoryUsage().consume((info) => ctx.dump(info))
  try {
    // 限制循环次数。异常退栈时释放局部数组，让宿主在堆恢复后再读取统计和异常。
    const result = await ctx.evalCodeAsync(
      `(() => {
        const held = []
        for (let i = 0; i < 50000; i++) held.push({ v: i, data: new Uint8Array(32) })
      })()`,
      'oom.js',
      { type: 'global' },
    )
    try {
      const stats = readStats()
      expect(stats.malloc_limit).toBe(limit)
      expect(stats.lc_soft_limit).toBe(limit - 64 * 1024)
      expect(stats.malloc_size).toBeGreaterThan(0)
      expect(stats.malloc_size).toBeLessThan(stats.lc_soft_limit)
      expect(stats.lc_peak_bytes).toBeGreaterThan(stats.lc_soft_limit)
      expect(stats.lc_peak_bytes).toBeLessThanOrEqual(limit)
      expect(stats.lc_refusals).toBeGreaterThan(0)
      expect(stats.lc_reserve_allocs).toBeGreaterThan(0)

      expect(result.error && ctx.dump(result.error)).toMatchObject({
        name: 'InternalError',
        message: 'out of memory',
      })
      expect(readStats()).toMatchObject({
        lc_refusals: stats.lc_refusals,
        lc_reserve_allocs: stats.lc_reserve_allocs,
      })
    } finally {
      result.dispose()
    }
  } finally {
    ctx.dispose()
    runtime.dispose()
  }
})

it('keeps the Worker OOM result when there is no space left to query heap usage', async () => {
  const result = { closed: true, failure: { code: 'memory_exceeded', message: 'out of memory' } }
  const worker: {
    postMessage: ReturnType<typeof vi.fn>
    onmessage?: (event: { data: ToWorker }) => Promise<void>
  } = { postMessage: vi.fn() }
  vi.stubGlobal('self', worker)
  vi.doMock('@/core/agent/ptc/worker/vm', () => ({
    createVm: async () => ({
      run: async () => result,
      usage: () => {
        throw new Error('out of memory')
      },
    }),
  }))
  try {
    await import('@/core/agent/ptc/worker/worker')
    await worker.onmessage?.({
      data: {
        type: 'run',
        generation: 1,
        input: {
          executionCount: 1,
          capabilities: capabilities(),
          source: '',
          filename: '@raw',
          options: {},
          deadline: Date.now() + 5000,
        },
      },
    })
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'done', generation: 1, result })
  } finally {
    vi.doUnmock('@/core/agent/ptc/worker/vm')
    vi.unstubAllGlobals()
  }
})

import { capabilities } from './fixtures/ptc'
import { expect, it, vi } from 'vitest'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import { newQuickJSAsyncWASMModuleFromVariant } from 'quickjs-emscripten-core'
import { MiB, jsHeapLimit } from '@/core/agent/ptc/shared/memory'
import type { Request, ToWorker } from '@/core/agent/ptc/shared/protocol'
import { createVm } from '@/core/agent/ptc/worker/vm'

it('charges buffers across an Asyncify host call and rejects allocations over the limit', async () => {
  const host = vi.fn(async (req: Request) => ({ value: { id: req.args[0] }, ref: 42 }))
  const emit = vi.fn()
  const vm = await createVm(host, emit)
  const result = await vm.run({
    source: `const a=new Uint8Array(48*1024**2); a[0]=77
    outputText(clip.get("x").id,a[0],debug.memory().jsBytes)
    new ArrayBuffer(20*1024**2)`,
    capabilities: capabilities(),
    options: {},
    filename: '@raw',
    deadline: Date.now() + 5000,
  })
  expect(result.failure?.code).toBe('memory_exceeded')
  expect(host).toHaveBeenCalledOnce()
  const [id, byte, heap] = emit.mock.calls[0]![0].trimEnd().split(' ')
  expect([id, byte]).toEqual(['x', '77'])
  expect(Number(heap)).toBeGreaterThan(48 * MiB)
  expect(Number(heap)).toBeLessThanOrEqual(jsHeapLimit)
})

it('allows a caught allocation failure to be handled inside one script', async () => {
  const emit = vi.fn()
  const vm = await createVm(vi.fn(), emit)
  try {
    expect(
      await vm.run({
        source: `let a=new ArrayBuffer(48*1024**2)
      try { new ArrayBuffer(20*1024**2) } catch(e){outputText(e.name,e.message)}
      a=null
      outputText(debug.memory().jsBytes)
      a=new ArrayBuffer(48*1024**2)
      outputText(debug.memory().jsBytes)`,
        capabilities: capabilities(),
        options: {},
        filename: '@raw',
        deadline: Date.now() + 5000,
      }),
    ).toEqual({})
    expect(emit).toHaveBeenCalledWith('InternalError out of memory\n')
    expect(Number(emit.mock.calls[1]![0])).toBeLessThan(16 * MiB)
    expect(Number(emit.mock.calls[2]![0])).toBeGreaterThan(48 * MiB)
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

it('reports OOM without re-entering the closed VM to query heap usage', async () => {
  const result = { failure: { code: 'memory_exceeded', message: 'out of memory' } }
  const dispose = vi.fn()
  const worker: {
    postMessage: ReturnType<typeof vi.fn>
    onmessage?: (event: { data: ToWorker }) => Promise<void>
  } = { postMessage: vi.fn() }
  vi.stubGlobal('self', worker)
  vi.doMock('@/core/agent/ptc/worker/vm', () => ({
    createVm: async () => ({
      run: async () => result,
      dispose,
    }),
  }))
  try {
    await import('@/core/agent/ptc/worker/worker')
    await worker.onmessage?.({
      data: {
        type: 'run',
        generation: 1,
        input: {
          capabilities: capabilities(),
          source: '',
          filename: '@raw',
          options: {},
          deadline: Date.now() + 5000,
        },
      },
    })
    expect(dispose).not.toHaveBeenCalled()
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'done', generation: 1, result })
  } finally {
    vi.doUnmock('@/core/agent/ptc/worker/vm')
    vi.unstubAllGlobals()
  }
})

it.each([
  ['throw Error("out of memory")', 'js_error'],
  ['throw Object.create(null)', 'js_error'],
  ['throw { name:"SyntaxError", code:"js_syntax", get message(){throw 1} }', 'js_error'],
  [
    'throw Object.assign(new Error("out of memory"), { name:"InternalError", code:"memory_exceeded" })',
    'js_error',
  ],
  ['try { new ArrayBuffer(80*1024**2) } catch { throw new Error("ordinary") }', 'js_error'],
  ['try { new ArrayBuffer(80*1024**2) } catch (e) { throw Object.create(e) }', 'js_error'],
  [
    'try { new ArrayBuffer(80*1024**2) } catch (e) { e.message="ordinary";e.code="js_error";Object.setPrototypeOf(e,null);throw e }',
    'memory_exceeded',
  ],
  ['throw new InternalError("out of memory")', 'js_error'],
])('classifies the actual thrown value in %s', async (source, code) => {
  const vm = await createVm(vi.fn(), vi.fn())
  const result = await vm.run({
    source,
    capabilities: capabilities(),
    options: {},
    filename: '@raw',
    deadline: Date.now() + 5000,
  })
  if (result.failure?.code !== 'memory_exceeded') vm.dispose()
  expect(result.failure?.code).toBe(code)
})

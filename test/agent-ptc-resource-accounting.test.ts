import { expect, it, vi } from 'vitest'
import { createCompute } from '@/core/agent/ptc/worker/compute'
import { createVm } from '@/core/agent/ptc/worker/vm'
import * as numeric from '@/core/agent/ptc/worker/numeric'
import { capabilities } from './fixtures/ptc'

vi.mock('@/core/agent/ptc/shared/memory', async (original) => ({
  ...(await original<object>()),
  mediaLimit: 64,
}))

// 只在来宾中计数，宿主提交时核验原始对象的 WeakRef 不计入脚本开销。
vi.mock('@/core/agent/ptc/worker/guest.js?raw', async (original) => {
  const { default: guest } = await original<{ default: string }>()
  return {
    default: `(() => {
    let visits = 0
    class WeakRef extends globalThis.WeakRef {
      deref() { visits++; return super.deref() }
    }
    Object.defineProperty(globalThis, 'weakVisits', {get: () => visits})
    return (${guest})
  })()`,
  }
})

it('does not sweep live snapshots during SDK calls or memory diagnostics', async () => {
  const clips = Array.from({ length: 1000 }, (_, i) => ({ id: 'c' + i, start: i }))
  const output = vi.fn()
  const vm = await createVm(
    async (req) =>
      req.name === 'timeline.clips'
        ? { value: clips, links: clips.map((_, i) => ({ path: [i], ref: i + 1 })) }
        : { value: Number(req.args[0]) / 30 },
    output,
  )
  try {
    expect(
      await vm.run({
        capabilities: capabilities(),
        filename: '@raw',
        options: {},
        deadline: Date.now() + 10000,
        source: `
        const items=timeline.clips()
        for(const c of items) debug.assert(time.frame2second(c.start)===c.start/30)
        debug.memory()
        outputText(items.length,weakVisits)
      `,
      }),
    ).toEqual({})
    expect(output).toHaveBeenCalledExactlyOnceWith('1000 0\n')
  } finally {
    vm.dispose()
  }
})

const pixels = (data: Uint8Array) => ({
  layout: 'gray8' as const,
  width: data.length,
  height: 1,
  data,
})
const empty = { images: 0, arrays: 0, mediaBytes: 0 }

it.each([false, true])(
  'returns a stream on local Mat budget failure only if still open (last=%s)',
  async (last) => {
    const actions: string[] = []
    const vm = await createVm(async ({ stream }) => {
      if (!stream)
        return { value: { width: 65, height: 1, start: 0, stop: last ? 1 : 2 }, streamId: 's' }
      actions.push(stream.action)
      if (stream.action === 'return') return { value: undefined }
      return {
        value: { frame: 0 },
        pixels: pixels(new Uint8Array(65)),
        ...(last && { closed: true as const }),
      }
    }, vi.fn())
    try {
      const result = await vm.run({
        capabilities: capabilities(),
        filename: '@raw',
        options: {},
        deadline: Date.now() + 5000,
        source: 'const s=ai.segmentPortrait("/v"); try { s.next() } finally { s.return() }',
      })
      expect(result.failure?.code).toBe('memory_exceeded')
      expect(actions).toEqual(last ? ['next'] : ['next', 'return'])
    } finally {
      vm.dispose()
    }
  },
)

function release(compute: ReturnType<typeof createCompute>, id: number) {
  return compute.run('cv.release', [null], { refs: [], slots: [{ path: ['0'], id }] })
}

it('keeps discarded handles charged until explicit release or the end of the script', async () => {
  const vm = await createVm(
    async () => ({ value: null, pixels: pixels(new Uint8Array(4)) }),
    vi.fn(),
  )
  try {
    const result = await vm.run({
      capabilities: capabilities(),
      filename: '@raw',
      options: {},
      deadline: Date.now() + 10000,
      source: `
        const held=[]
        for(let i=0;i<50;i++){
          const f=media.readVisual('/a'), a=np.ones([2],"uint8")
          held.push(f,a)
          try{np.release(f)}catch(e){debug.assert(e.code==="invalid_handle")}
          cv.release(f)
          np.release(a)
        }
        debug.assert(debug.memory().mediaBytes===0)
        debug.assert(debug.inspect(held[0]).type==="Released Mat")
        debug.assert(debug.inspect(held[1]).type==="Released NDArray")
        try { np.release(held[1]); debug.assert(false) }
        catch(e) { debug.assert(e.code==="invalid_handle" && e.received==="released") }
        const live=np.zeros([2],"uint8")
        np.ones([2],"uint8")
        for (let i=0;i<15;i++) media.readVisual('/a')
        debug.assert(debug.memory().arrays===2 && debug.memory().mediaBytes===64)
        try { media.readVisual('/a'); debug.assert(false) }
        catch(e) { debug.assert(e.code==="memory_exceeded") }
        np.release(live)
        debug.assert(debug.memory().images===15 && debug.memory().mediaBytes===62)
        const last=np.ones([2],"uint8")
        np.release(last)
        debug.assert(weakVisits===0)
      `,
    })
    expect(result).toEqual({})
  } finally {
    vm.dispose()
  }
})

it('charges by TypedArray identity and never revisits live pixels to report memory or check new allocations', async () => {
  const heap = new Uint8Array(64)
  const first = heap.subarray(0, 32)
  const access = vi.fn(() => first)
  const one = {
    ...pixels(first),
    get data() {
      return access()
    },
  }
  const second = pixels(heap.subarray(32))
  const queue = [one, one, second, second, pixels(new Uint8Array(1))]
  const compute = createCompute(async () => ({ value: null, pixels: queue.shift()! }))
  const read = () => compute.run('media.readVisual', ['/f'], { refs: [], slots: [] })
  await read()
  await read()
  expect(compute.memory()).toEqual({ images: 2, arrays: 0, mediaBytes: 32 })
  access.mockClear()
  await read()
  await read()
  expect(compute.memory()).toEqual({ images: 4, arrays: 0, mediaBytes: 64 })
  await expect(read()).resolves.toMatchObject({ error: { code: 'memory_exceeded' } })
  await expect(
    compute.run('np.ones', [[1], 'uint8'], { refs: [], slots: [] }),
  ).resolves.toMatchObject({
    error: { code: 'memory_exceeded' },
  })
  expect(compute.memory()).toEqual({ images: 4, arrays: 0, mediaBytes: 64 })
  expect(access).not.toHaveBeenCalled()
  expect(await release(compute, 1)).toEqual({})
  expect(await release(compute, 1)).toMatchObject({ error: { code: 'invalid_handle' } })
  await release(compute, 4)
  expect(compute.memory()).toEqual({ images: 2, arrays: 0, mediaBytes: 64 })
  await release(compute, 2)
  expect(compute.memory()).toEqual({ images: 1, arrays: 0, mediaBytes: 32 })
  await release(compute, 3)
  expect(compute.memory()).toEqual(empty)
})

it('rolls back partial multi-result allocations and preserves pre-existing owners', async () => {
  const frame = pixels(new Uint8Array(8))
  const compute = createCompute(async () => ({ value: null, pixels: frame }))
  await compute.run('media.readVisual', ['/f'], { refs: [], slots: [] })
  const result = vi.spyOn(numeric, 'numeric')
  try {
    result.mockReturnValueOnce([frame, [pixels(new Uint8Array(4)), Number.NaN]])
    await expect(compute.run('np.ones', [[1]], { refs: [], slots: [] })).resolves.toMatchObject({
      error: { code: 'invalid_value' },
    })
    expect(compute.memory()).toEqual({ images: 1, arrays: 0, mediaBytes: 8 })
    await release(compute, 1)
    expect(compute.memory()).toEqual(empty)
  } finally {
    result.mockRestore()
  }
})

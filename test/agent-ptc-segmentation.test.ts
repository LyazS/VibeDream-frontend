import type { CallContext } from '@/core/agent/ptc/runtime/execution'
import { ExecutionResources } from '@/core/agent/ptc/runtime/resources'
import { getPtcProgress } from '@/core/agent/ptc/runtime/progress'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as trackingReader from '@/core/agent/ptc/ai/tracking/reader'
import { segment, selectSubject } from '@/core/agent/ptc/modules/ai/segmentation'
import type { ExecutionContext } from '@/core/agent/ptc/runtime/execution'
import { PtcError, type Request } from '@/core/agent/ptc/shared/protocol'

const { infer, select, dispose, release, readerClosed, opened } = vi.hoisted(() => ({
  infer: vi.fn(),
  select: vi.fn(),
  dispose: vi.fn(),
  release: vi.fn(),
  readerClosed: vi.fn(),
  opened: vi.fn(),
}))
const { visualFile, ensureMediaReady } = vi.hoisted(() => ({
  visualFile: vi.fn(),
  ensureMediaReady: vi.fn(),
}))
vi.mock('@/core/asset/files', () => ({ assetFiles: { visualFile } }))
vi.mock('@/core/agent/ptc/modules/access', () => ({ fileContext: () => ({}) }))
vi.mock('@/core/agent/ptc/ai/segmentation/inference', () => ({
  MaskInference: class {
    constructor(readonly model: string) {}
    select = select
    dispose = dispose
    fallback = () => false
  },
}))
vi.mock('@/core/mediabunny/bunny-media', () => ({
  BunnyMedia: class {
    constructor(file: File) {
      opened(file)
    }
    ready = Promise.resolve()
    dispose = release
  },
}))
vi.mock('@/core/agent/ptc/ai/segmentation/input', () => ({
  VideoInput: class {
    prepare = (...args: unknown[]) => args
    dispose = dispose
  },
}))
vi.mock('@/core/agent/ptc/ai/segmentation/model', () => ({
  inferMask: async (args: unknown[]) => ({ alpha: await infer(...args) }),
}))
vi.mock('@/core/agent/ptc/ai/segmentation/client', async () => {
  const { streamMasks } = await import('@/core/agent/ptc/ai/segmentation/masks')
  return {
    readMasks: (
      job: Parameters<typeof streamMasks>[0],
      signal: AbortSignal,
      verify: () => void,
      update: (percent: number) => void,
    ) =>
      streamMasks(job, 'wasm', signal, (percent) => {
        verify()
        update(percent)
      }),
  }
})
vi.mock('@/core/agent/ptc/ai/tracking/reader', async (importOriginal) => ({
  ...(await importOriginal<typeof trackingReader>()),
  async *readFrames(
    _: unknown,
    _source: unknown,
    start: number,
    last: number,
    signal: AbortSignal,
  ) {
    const step = start > last ? -1 : 1
    try {
      for (let index = start; index !== last + step; index += step)
        yield { index, image: { index } }
    } finally {
      await readerClosed(signal)
    }
  },
}))

const ctx = {
  save: vi.fn(),
  restore: vi.fn(),
  rotate: vi.fn(),
  translate: vi.fn(),
  drawImage: vi.fn(),
}
const file = new File([], 'a.mp4')
const getOriFile = vi.fn(() => file)
const asset = {
  id: 'v',
  mediaType: 'video',
  mediaStatus: 'ready',
  duration: 65,
  runtime: {
    bunny: {
      bunnyMedia: {
        width: 5,
        height: 3,
        clockwiseRotation: 90,
        getOriFile,
      },
    },
  },
}
const seed = {
  width: 5,
  height: 3,
  layout: 'gray8' as const,
  data: Uint8Array.from({ length: 15 }, (_, i) => (i === 10 ? 255 : 0)),
}
let controller: AbortController
function invoke(req: Request) {
  return segment(
    {
      method: req.name,
      execution: {
        resources,
        signal: controller.signal,
        toolCallId: 'mask',
        store: { ensureMediaReady },
      },
      assertActive() {
        controller.signal.throwIfAborted()
        if (!allowed) throw new PtcError('unavailable', 'denied')
      },
    } as unknown as CallContext,
    req,
  )
}
let resources: ExecutionResources
let allowed: boolean
beforeEach(() => {
  vi.clearAllMocks()
  allowed = true
  controller = new AbortController()
  visualFile.mockReturnValue({ asset })
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext = () => ctx
    },
  )
  infer.mockResolvedValue(new Uint8Array(15).fill(255))
  resources = new ExecutionResources()
})
afterEach(async () => {
  await resources.dispose()
  expect(getPtcProgress('mask')).toBeUndefined()
  vi.unstubAllGlobals()
})
async function open(options: Record<string, unknown>, pixels?: Request['pixels']) {
  const name = 'ai.segmentSubject'
  const res = await invoke({ name, refs: [], args: ['/a.mp4', options], pixels })
  if (!('streamId' in res) || !res.streamId) throw Error('no stream')
  const id = res.streamId
  return () => invoke({ name, refs: [], args: [], stream: { id, action: 'next' } })
}

it('releases an aborted engine and owns only the current selection engine per execution', async () => {
  vi.stubGlobal('ImageData', class {})
  const request = () => {
    const { signal } = controller
    const execution = { resources, signal, toolCallId: 'mask' } as ExecutionContext
    return selectSubject(
      { execution, method: 'ai.selectSubject', assertActive: () => signal.throwIfAborted() },
      {
        name: 'ai.selectSubject',
        args: [null, { points: [{ x: 1, y: 1 }] }],
        refs: [],
        pixels: seed,
      },
    )
  }
  select.mockImplementationOnce(() => {
    controller.abort(new PtcError('cancelled', 'stopped'))
    controller.signal.throwIfAborted()
  })
  await expect(request()).rejects.toMatchObject({ code: 'cancelled' })
  expect(dispose).toHaveBeenCalledOnce()
  expect(resources.size).toBe(0)
  controller = new AbortController()
  select.mockResolvedValueOnce({ alpha: new Uint8Array(15).fill(255), score: 1 })
  await expect(request()).resolves.toMatchObject({ value: { score: 1 } })
  const engine = resources.find('selection', 'ai.selectSubject')
  expect(engine).toBeDefined()
  select.mockResolvedValueOnce({ alpha: new Uint8Array(15).fill(255), score: 1 })
  await request()
  expect(resources.find('selection', 'ai.selectSubject')).toEqual(engine)
  expect(select).toHaveBeenCalledTimes(3)
  expect(visualFile).not.toHaveBeenCalled()
  expect(resources.size).toBe(1)
  expect(dispose).toHaveBeenCalledOnce()
})

it('keeps the original file and rotation across reverse and forward sweeps after path replacement', async () => {
  const next = await open({ start: 60, frame: 63, mask: null }, seed)
  expect(getOriFile).toHaveBeenCalledOnce()
  infer.mockResolvedValueOnce(new Uint8Array(15).fill(255)).mockImplementationOnce(() => {
    visualFile.mockReturnValue({ asset: { ...asset, id: 'other', mediaStatus: 'missing' } })
    return new Uint8Array(15)
  })
  for (const frame of [60, 61, 62, 63, 64])
    await expect(next()).resolves.toMatchObject({ value: { frame } })
  expect(visualFile).toHaveBeenCalledOnce()
  expect(getOriFile).toHaveBeenCalledOnce()
  expect(opened.mock.calls[0][0]).toBe(file)
  expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2)
  expect(ctx.drawImage).toHaveBeenCalledWith({ index: 62 }, -1.5, -2.5, 3, 5)
  expect(infer).toHaveBeenCalledTimes(5)
  expect(dispose).toHaveBeenCalledOnce()
  expect(readerClosed).toHaveBeenCalledTimes(3)
  expect(release).toHaveBeenCalledOnce()
  await expect(next()).rejects.toMatchObject({ code: 'invalid_handle' })
})

it.each(['cancelled', 'worker_lost', 'unavailable'])(
  'discards the buffered prefix on %s',
  async (code) => {
    const next = await open({ start: 60, frame: 62, mask: null }, seed)
    await expect(next()).resolves.toMatchObject({ value: { frame: 60 } })
    if (code === 'unavailable') allowed = false
    else controller.abort(new PtcError(code as 'cancelled' | 'worker_lost', code))
    if (controller.signal.aborted) expect(getPtcProgress('mask')).toBeUndefined()
    await expect(next()).rejects.toMatchObject({ code })
    expect(getPtcProgress('mask')).toBeUndefined()
    expect(infer).toHaveBeenCalledTimes(3)
    expect(dispose).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
  },
)
it('returns a copy of a single confirmed anchor without loading a worker', async () => {
  const { data } = seed
  const next = await open({ start: 64, frame: 64, mask: null }, seed)
  const res = await next()
  expect(res).toMatchObject({ value: { frame: 64 }, pixels: { data } })
  expect('pixels' in res && res.pixels?.data).not.toBe(data)
  expect(infer).not.toHaveBeenCalled()
})
it('uses the input anchor even when the initialization result differs', async () => {
  const next = await open({ start: 62, frame: 62, stop: 64, mask: null }, seed)
  await expect(next()).resolves.toMatchObject({ value: { frame: 62 }, pixels: { data: seed.data } })
  expect(infer).toHaveBeenCalledWith(expect.anything(), 'edgetam', 'wasm', {
    task: 'anchor',
    prior: seed.data,
  })
})

it.each([{}, { points: [{ x: 1, y: 1 }] }, { box: [0, 0, 4, 3] }])(
  'rejects a missing mask or obsolete prompts %j',
  async (input) => {
    await expect(open({ frame: 0, ...input })).rejects.toMatchObject({ code: 'invalid_arguments' })
    if (Object.keys(input).length) {
      await expect(open({ frame: 0, mask: null, ...input }, seed)).rejects.toMatchObject({
        code: 'invalid_arguments',
      })
    }
    expect(infer).not.toHaveBeenCalled()
  },
)

it('rejects mismatched, nonbinary and empty masks', async () => {
  for (const [width, value] of [
    [4, 255],
    [5, 127],
  ]) {
    const data = new Uint8Array(width * 3).fill(255)
    data[1] = value
    await expect(
      open({ frame: 0, mask: null }, { width, height: 3, layout: 'gray8', data }),
    ).rejects.toThrow()
  }
  await expect(
    open({ frame: 0, mask: null }, { ...seed, data: new Uint8Array(15) }),
  ).rejects.toThrow()
  expect(infer).not.toHaveBeenCalled()
})

it('counts the anchor and both sweeps once, including before the first mask is delivered', async () => {
  const next = await open({ start: 60, frame: 62, mask: null }, seed)
  expect(getPtcProgress('mask')).toBeUndefined()
  const seen: (number | undefined)[] = []
  infer.mockImplementation(() => {
    seen.push(getPtcProgress('mask')!.percent)
    return new Uint8Array(15).fill(255)
  })
  for (const percent of [60, 60, 60, 80, undefined]) {
    await next()
    expect(getPtcProgress('mask')?.percent).toBe(percent)
  }
  expect(seen).toEqual([undefined, 20, 40, 60, 80])
  expect(getPtcProgress('mask')).toBeUndefined()
})

it('clears portrait progress on early iterator return', async () => {
  const name = 'ai.segmentPortrait'
  const res = await invoke({ name, refs: [], args: ['/a.mp4', { start: 61 }] })
  if (!('streamId' in res) || !res.streamId) throw Error('no stream')
  const id = res.streamId
  visualFile.mockImplementation(() => {
    throw Error('removed')
  })
  await invoke({ name, refs: [], args: [], stream: { id, action: 'next' } })
  expect(getPtcProgress('mask')?.percent).toBe(25)
  expect(getOriFile).toHaveBeenCalledOnce()
  expect(visualFile).toHaveBeenCalledOnce()
  await invoke({ name, refs: [], args: [], stream: { id, action: 'return' } })
  expect(getPtcProgress('mask')).toBeUndefined()
})

it('ends blocked inference before a late result, releasing the frame, engine and progress once', async () => {
  const start = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<Uint8Array>()
  infer.mockImplementationOnce(() => {
    start.resolve()
    return gate.promise
  })
  const next = await open({ start: 60, frame: 63, mask: null }, seed)
  const pending = next()
  try {
    await start.promise
    const inferenceSignal = controller.signal
    expect(inferenceSignal.aborted).toBe(false)
    controller.abort()
    expect(inferenceSignal.aborted).toBe(true)
    await expect(pending).rejects.toBe(controller.signal.reason)
    await resources.dispose()
    await resources.dispose()
    expect(readerClosed).toHaveBeenCalledOnce()
    expect(dispose).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
    expect(getPtcProgress('mask')).toBeUndefined()
  } finally {
    gate.resolve(new Uint8Array(15))
  }
})

it('releases a partially opened mask stream when the canvas is unavailable', async () => {
  const canvas = { getContext: () => null, width: 0, height: 0 }
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor() {
        return canvas
      }
    },
  )
  const next = await open({ start: 0, stop: 3, frame: 0, mask: null }, seed)
  await expect(next()).rejects.toMatchObject({ code: 'analysis_failed' })
  expect(resources.size).toBe(0)
  expect(dispose).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledOnce()
  expect(canvas).toMatchObject({ width: 0, height: 0 })
})

it('keeps the initialization error and reports every failed cleanup independently', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const engineError = new Error('engine cleanup')
  const runtimeError = new Error('runtime cleanup')
  const canvas = { getContext: () => null, width: 0, height: 0 }
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor() {
        return canvas
      }
    },
  )
  dispose.mockImplementationOnce(() => {
    throw engineError
  })
  release.mockRejectedValueOnce(runtimeError)
  try {
    const next = await open({ start: 0, stop: 3, frame: 0, mask: null }, seed)
    await expect(next()).rejects.toMatchObject({ code: 'analysis_failed' })
    await resources.dispose()
    expect(warn).toHaveBeenCalledWith('释放分割资源失败', engineError)
    expect(warn).toHaveBeenCalledWith('释放分割资源失败', runtimeError)
    expect(canvas).toMatchObject({ width: 0, height: 0 })
  } finally {
    warn.mockRestore()
  }
})

it.each(['last frame', 'return', 'dispose'])(
  'waits for reader cleanup on %s and reports failures to the resource owner',
  async (end) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const name = 'ai.segmentPortrait'
    const stop = end === 'last frame' ? 1 : 2
    const result = await invoke({ name, refs: [], args: ['/a.mp4', { stop }] })
    if (!('streamId' in result) || !result.streamId) throw Error('no stream')
    const id = result.streamId
    const failure = Error('iterator close failed')
    const entered = Promise.withResolvers<boolean>()
    const gate = Promise.withResolvers<void>()
    readerClosed.mockImplementationOnce(async (signal: AbortSignal) => {
      entered.resolve(signal.aborted)
      await gate.promise
      throw failure
    })
    try {
      const next = invoke({ name, refs: [], args: [], stream: { id, action: 'next' } })
      if (end !== 'last frame') await next
      const closing =
        end === 'last frame'
          ? next
          : end === 'return'
            ? invoke({ name, refs: [], args: [], stream: { id, action: 'return' } })
            : resources.dispose()
      expect(await entered.promise).toBe(false)
      expect(dispose).not.toHaveBeenCalled()
      gate.resolve()
      await closing
      await resources.dispose()
      expect(warn).toHaveBeenCalledWith('释放脚本资源失败', failure)
      expect(release).toHaveBeenCalledOnce()
      expect(dispose).toHaveBeenCalledOnce()
      expect(readerClosed).toHaveBeenCalledOnce()
    } finally {
      gate.resolve()
      warn.mockRestore()
    }
  },
)

it('restarts forward propagation from the initial anchor and returns the input mask exactly once', async () => {
  infer.mockImplementationOnce(() => new Uint8Array(15))
  const next = await open({ start: 60, frame: 62, mask: null }, seed)
  for (const frame of [60, 61, 62, 63, 64]) {
    const row = await next()
    expect(row).toMatchObject({
      value: { frame },
      pixels: { data: frame === 62 ? seed.data : new Uint8Array(15).fill(255) },
    })
  }
  expect(infer.mock.calls.map((args) => args[3])).toEqual([
    { task: 'anchor', prior: seed.data },
    { task: 'propagate', last: false },
    { task: 'propagate', last: true },
    { task: 'propagate', last: false },
    { task: 'propagate', last: true },
  ])
  expect(resources.size).toBe(0)
})

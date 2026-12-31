import { ExecutionResources } from '@/core/agent/ptc/runtime/resources'
import { getPtcProgress } from '@/core/agent/ptc/runtime/progress'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as trackingReader from '@/core/tracking/reader'
import {
  invokeMask,
  selectSubject,
  type SelectionCache,
} from '@/core/agent/ptc/modules/ai/segmentation'
import type { ExecutionContext } from '@/core/agent/ptc/runtime/execution'
import { PtcError, type Request } from '@/core/agent/ptc/shared/protocol'

const { infer, select, dispose, release, readerClosed } = vi.hoisted(() => ({
  infer: vi.fn(),
  select: vi.fn(),
  dispose: vi.fn(),
  release: vi.fn(),
  readerClosed: vi.fn(),
}))
// 分析用例直接注入 visualFile，不加载浏览器的文件和附件服务。
vi.mock('@/core/agent/ptc/modules/access', () => ({
  visualSource: () => {
    throw Error('unexpected editor access')
  },
}))
vi.mock('@/core/unifiedStore', () => ({
  useUnifiedStore: () => ({ ensureMediaReady: async () => {} }),
}))
vi.mock('@/core/segmentation/inference', () => ({
  MaskInference: class {
    constructor(readonly model: string) {}
    select = select
    infer = infer
    dispose = dispose
    fallback = () => false
  },
}))
vi.mock('@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime', () => ({
  MediaBunnyTimelineClipRuntime: class {
    dispose = release
  },
}))
vi.mock('@/core/tracking/reader', async (importOriginal) => ({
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
const asset = {
  id: 'v',
  mediaType: 'video',
  mediaStatus: 'ready',
  duration: 65,
  runtime: { bunny: { bunnyMedia: { width: 5, height: 3, clockwiseRotation: 90 } } },
}
const seed = {
  width: 5,
  height: 3,
  layout: 'gray8' as const,
  data: Uint8Array.from({ length: 15 }, (_, i) => (i === 10 ? 255 : 0)),
}
const visualFile = vi.fn()
let controller: AbortController
function invoke(req: Request) {
  return invokeMask(
    req,
    resources,
    visualFile,
    { signal: controller.signal, toolCallId: 'mask' },
    () => {
      controller.signal.throwIfAborted()
      if (!allowed) throw new PtcError('unavailable', 'denied')
    },
  )
}
let resources: ExecutionResources
let allowed: boolean
beforeEach(() => {
  vi.clearAllMocks()
  allowed = true
  controller = new AbortController()
  visualFile.mockReturnValue({ asset })
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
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

it('replaces a cancelled selection engine before retrying in the same session', async () => {
  vi.stubGlobal('ImageData', class {})
  const analysis: SelectionCache = {}
  const request = () => {
    const { signal } = controller
    const execution = { session: { analysis }, signal, toolCallId: 'mask' } as ExecutionContext
    return selectSubject(
      { execution, method: 'ai.selectSubject', assertActive: () => signal.throwIfAborted() },
      {
        name: 'ai.selectSubject',
        args: [null, { points: [{ x: 1, y: 1 }] }],
        imageId: 1,
        refs: [],
        pixels: [seed],
      },
    )
  }
  select.mockImplementationOnce(() => {
    controller.abort(new PtcError('cancelled', 'stopped'))
    controller.signal.throwIfAborted()
  })
  await expect(request()).rejects.toMatchObject({ code: 'cancelled' })
  expect(dispose).toHaveBeenCalledOnce()
  expect(analysis.engine).toBeUndefined()
  controller = new AbortController()
  select.mockResolvedValueOnce({ alpha: new Uint8Array(15).fill(255), score: 1 })
  await expect(request()).resolves.toMatchObject({ value: { score: 1 } })
  expect(analysis.engine).toBeDefined()
  expect(dispose).toHaveBeenCalledOnce()
})

it('draws rotated frames upright, checks each reverse frame and closes when the path points to another asset', async () => {
  const next = await open({ start: 60, frame: 63, mask: null }, [seed])
  infer.mockResolvedValueOnce(new Uint8Array(15).fill(255)).mockImplementationOnce(() => {
    visualFile.mockReturnValue({ asset: { ...asset, id: 'other' } })
    return new Uint8Array(15)
  })
  await expect(next()).rejects.toMatchObject({ code: 'clip_changed' })
  expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2)
  expect(ctx.drawImage).toHaveBeenLastCalledWith({ index: 62 }, -1.5, -2.5, 3, 5)
  expect(infer).toHaveBeenCalledTimes(2)
  expect(dispose).toHaveBeenCalledOnce()
  expect(readerClosed).toHaveBeenCalledTimes(2)
  expect(release).toHaveBeenCalledOnce()
  await expect(next()).rejects.toMatchObject({ code: 'invalid_handle' })
})

it.each(['cancelled', 'worker_lost', 'unavailable'])(
  'discards the buffered prefix on %s',
  async (code) => {
    const next = await open({ start: 60, frame: 62, mask: null }, [seed])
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
  const next = await open({ start: 64, frame: 64, mask: null }, [seed])
  const res = await next()
  expect(res).toMatchObject({ value: { frame: 64 }, pixels: { data } })
  expect('pixels' in res && res.pixels?.data).not.toBe(data)
  expect(infer).not.toHaveBeenCalled()
})
it('uses the input anchor even when the initialization result differs', async () => {
  const next = await open({ start: 62, frame: 62, stop: 64, mask: null }, [seed])
  await expect(next()).resolves.toMatchObject({ value: { frame: 62 }, pixels: { data: seed.data } })
  expect(infer).toHaveBeenCalledWith(expect.anything(), [], true, expect.any(AbortSignal), {
    kind: 'anchor',
    alpha: seed.data,
  })
})

it.each([{}, { points: [{ x: 1, y: 1 }] }, { box: [0, 0, 4, 3] }])(
  'rejects a missing mask or obsolete prompts %j',
  async (input) => {
    await expect(open({ frame: 0, ...input })).rejects.toMatchObject({ code: 'invalid_arguments' })
    if (Object.keys(input).length) {
      await expect(open({ frame: 0, mask: null, ...input }, [seed])).rejects.toMatchObject({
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
      open({ frame: 0, mask: null }, [{ width, height: 3, layout: 'gray8', data }]),
    ).rejects.toThrow()
  }
  await expect(
    open({ frame: 0, mask: null }, [{ ...seed, data: new Uint8Array(15) }]),
  ).rejects.toThrow()
  expect(infer).not.toHaveBeenCalled()
})

it('counts the anchor and both sweeps once, including before the first mask is delivered', async () => {
  const next = await open({ start: 60, frame: 62, mask: null }, [seed])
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
  await invoke({ name, refs: [], args: [], stream: { id, action: 'next' } })
  expect(getPtcProgress('mask')?.percent).toBe(25)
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
  const next = await open({ start: 60, frame: 63, mask: null }, [seed])
  const pending = next()
  try {
    await start.promise
    const inferenceSignal = infer.mock.calls[0]![3] as AbortSignal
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
  vi.stubGlobal('document', { createElement: () => canvas })
  const next = await open({ start: 0, stop: 3, frame: 0, mask: null }, [seed])
  await expect(next()).rejects.toMatchObject({ code: 'analysis_failed' })
  expect(resources.size).toBe(0)
  expect(dispose).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledOnce()
  expect(canvas).toMatchObject({ width: 0, height: 0 })
})

it('keeps the initialization error and reports every failed cleanup to the session', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const engineError = new Error('engine cleanup')
  const runtimeError = new Error('runtime cleanup')
  const canvas = { getContext: () => null, width: 0, height: 0 }
  vi.stubGlobal('document', { createElement: () => canvas })
  dispose.mockImplementationOnce(() => {
    throw engineError
  })
  release.mockRejectedValueOnce(runtimeError)
  try {
    const next = await open({ start: 0, stop: 3, frame: 0, mask: null }, [seed])
    await expect(next()).rejects.toMatchObject({ code: 'analysis_failed' })
    expect(await resources.dispose()).toBe(false)
    expect(warn).toHaveBeenCalledWith('释放脚本资源失败', engineError)
    expect(warn).toHaveBeenCalledWith('释放脚本资源失败', runtimeError)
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
      expect(await resources.dispose()).toBe(false)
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

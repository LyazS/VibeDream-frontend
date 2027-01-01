import type { CallContext } from '@/core/agent/ptc/runtime/execution'
import { ExecutionResources } from '@/core/agent/ptc/runtime/resources'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { vision } from '@/core/agent/ptc/modules/ai/mediapipe'
import { getPtcProgress } from '@/core/agent/ptc/runtime/progress'
import { PtcError } from '@/core/agent/ptc/shared/protocol'
import { analyze } from '@/core/agent/ptc/ai/mediapipe/client'
import type { Config, Input, VisionJob } from '@/core/agent/ptc/ai/mediapipe/protocol'
import type { StreamCommand } from '@/core/agent/ptc/ai/runtime/stream'
import type { VisionMethod } from '@/core/agent/ptc/ai/mediapipe/catalog'

type Command = StreamCommand<VisionJob>

const { loadResources } = vi.hoisted(() => ({ loadResources: vi.fn() }))
const { visualFile, ensureMediaReady } = vi.hoisted(() => ({
  visualFile: vi.fn(),
  ensureMediaReady: vi.fn(),
}))
vi.mock('@/core/asset/files', () => ({ assetFiles: { visualFile } }))
vi.mock('@/core/agent/ptc/modules/access', () => ({ fileContext: () => ({}) }))
vi.mock('@/core/agent/ptc/ai/mediapipe/resources', () => ({ loadResources }))

const terminate = vi.fn()
const close = vi.fn()
const post = vi.fn<(command: Command, send: (reply: object) => void) => void>()
class WorkerStub {
  onmessage!: (event: { data: unknown }) => void
  terminate = terminate
  postMessage({ id, input: command }: { id: number; input: Command }) {
    const deliver = this.onmessage
    const send = (reply: object) => deliver({ data: { id, ...reply } })
    if (command.type === 'close') {
      close()
      send({ type: 'done', result: null })
    } else post(command, send)
  }
}
const file = new File([], 'v.mp4')
const path = '/v.mp4'
const media = { width: 640, height: 480, clockwiseRotation: 90, getOriFile: vi.fn(() => file) }
const asset = {
  id: 'v',
  mediaType: 'video',
  mediaStatus: 'ready',
  runtime: { bunny: { bunnyMedia: media } },
  duration: 70,
}
let controller: AbortController
function invoke(req: Parameters<typeof vision>[1]) {
  return vision(
    {
      method: req.name,
      assertActive: current,
      execution: {
        resources,
        signal: controller.signal,
        toolCallId: 'vision',
        store: { ensureMediaReady },
      },
    } as unknown as CallContext,
    req,
  )
}
let resources: ExecutionResources
let allowed = true
const current = () => {
  controller.signal.throwIfAborted()
  if (!allowed) throw new PtcError('unavailable', 'revoked')
}
const name = 'ai.detectFaces'
const options = { start: 60, stop: 70, step: 4 }
const sample = (frame: number) => ({ type: 'done', result: { frame, items: [] } })
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('Worker', WorkerStub)
  allowed = true
  let index = 0
  post.mockImplementation((command, send) => {
    if (command.type === 'start') index = 60
    send(sample(index))
    index += 4
  })
  loadResources.mockResolvedValue({})
  visualFile.mockReturnValue({ asset })
  controller = new AbortController()
  resources = new ExecutionResources()
})
afterEach(async () => {
  await resources.dispose()
  expect(getPtcProgress('vision')).toBeUndefined()
  vi.unstubAllGlobals()
})
async function open(params: unknown = options, method: VisionMethod = name) {
  const result = await invoke({ name: method, args: [path, params], refs: [] })
  if (!('streamId' in result) || !result.streamId) throw Error('no stream')
  const id = result.streamId
  const step = (action: 'next' | 'return' = 'next', caller: VisionMethod = method) =>
    invoke({ name: caller, refs: [], args: [], stream: { action, id } })
  return { step, range: result.value }
}

it('opens lazily, counts samples and recomputes even complete identical ranges', async () => {
  const first = await open()
  expect(first.range).toEqual({ ...options, width: 640, height: 480 })
  expect(loadResources).not.toHaveBeenCalled()
  await expect(first.step('next', 'ai.poseLandmarks')).rejects.toMatchObject({
    code: 'invalid_handle',
  })
  await expect(first.step()).resolves.toEqual({ value: { frame: 60, items: [] } })
  expect(getPtcProgress('vision')?.percent).toBe(40)
  await first.step('return')
  expect(close).toHaveBeenCalledOnce()
  expect(terminate).toHaveBeenCalledOnce()
  expect(getPtcProgress('vision')).toBeUndefined()
  for (let i = 0; i < 2; i++) {
    const { step } = await open()
    for (const frame of [60, 64, 68])
      await expect(step()).resolves.toEqual({
        value: { frame, items: [] },
        ...(frame === 68 && { closed: true }),
      })
    await expect(step()).rejects.toMatchObject({ code: 'invalid_handle' })
  }
  expect(post).toHaveBeenCalledTimes(7)
  expect(terminate).toHaveBeenCalledTimes(3)
  await (await open({ ...options, minScore: 0.7 })).step()
  await (await open({ ...options, stop: 66 })).step()
  expect(post).toHaveBeenCalledTimes(9)
})

it.each([
  [{ step: 0 }, name, 'invalid_range'],
  [{ step: 1.5 }, name, 'invalid_range'],
  [{ start: 10, stop: 10 }, name, 'invalid_range'],
  [{ stop: 71 }, name, 'invalid_range'],
  [{ minScore: NaN }, name, 'invalid_range'],
  [{ minScore: 1.1 }, name, 'invalid_range'],
  [{ categories: [] }, 'ai.detectObjects', 'invalid_arguments'],
  [{ categories: ['unknown'] }, 'ai.detectObjects', 'invalid_arguments'],
  [{ maxResults: -1 }, 'ai.detectObjects', 'invalid_range'],
  [{ world: true }, 'ai.faceLandmarks', 'invalid_arguments'],
  [{ maxPoses: 0 }, 'ai.poseLandmarks', 'invalid_range'],
  [{ world: 'true' }, 'ai.handLandmarks', 'invalid_arguments'],
  [{ maxHands: 1 }, 'ai.holisticLandmarks', 'invalid_arguments'],
  [{ delegate: 'GPU' }, name, 'invalid_arguments'],
] as const)('rejects %o on %s before download', async (params, method, code) => {
  await expect(open(params, method)).rejects.toMatchObject({ code })
  expect(loadResources).not.toHaveBeenCalled()
})
it('normalizes allowlists and keeps the actual file and rotation', async () => {
  const stream = await open(
    { ...options, categories: ['person', 'car', 'person'] },
    'ai.detectObjects',
  )
  await stream.step()
  expect(post.mock.calls[0]![0]).toMatchObject({
    job: {
      config: {
        name: 'ai.detectObjects',
        categories: ['car', 'person'],
        minScore: 0.5,
        maxResults: 10,
      },
      input: { file, source: { width: 640, height: 480, rotation: 90 }, range: options },
    },
  })
})

it.each(['unavailable', 'cancelled', 'timeout'])(
  'discards in-flight results on %s',
  async (code) => {
    const stream = await open()
    post.mockImplementationOnce((_, send) => {
      if (code === 'unavailable') allowed = false
      else controller.abort(new PtcError(code as 'cancelled' | 'timeout', code))
      send(sample(60))
    })
    await expect(stream.step()).rejects.toMatchObject({ code })
    expect(close).not.toHaveBeenCalled()
    expect(terminate).toHaveBeenCalledOnce()
    expect(getPtcProgress('vision')).toBeUndefined()
  },
)
it('does not substitute an empty detection for a missing video frame', async () => {
  const stream = await open()
  post.mockImplementationOnce((_, send) => send(sample(64)))
  await expect(stream.step()).rejects.toMatchObject({ code: 'decode_failed' })
  expect(terminate).toHaveBeenCalledOnce()
})
it.each([
  'ai.detectFaces',
  'ai.detectObjects',
  'ai.faceLandmarks',
  'ai.poseLandmarks',
  'ai.handLandmarks',
  'ai.holisticLandmarks',
] as const)(
  'captures one file at %s open, even before the first pull, and resolves anew on the next call',
  async (method) => {
    const { step } = await open(options, method)
    expect(visualFile).toHaveBeenCalledOnce()
    expect(media.getOriFile).toHaveBeenCalledOnce()
    const replacement = new File(['other'], 'v.mp4')
    const getOriFile = vi.fn(() => replacement)
    visualFile.mockReturnValue({
      asset: {
        ...asset,
        id: 'other',
        runtime: { bunny: { bunnyMedia: { ...media, getOriFile } } },
      },
    })
    for (const frame of [60, 64, 68])
      await expect(step()).resolves.toMatchObject({ value: { frame } })
    expect(visualFile).toHaveBeenCalledOnce()
    expect(ensureMediaReady).not.toHaveBeenCalled()
    expect(media.getOriFile).toHaveBeenCalledOnce()
    expect(getOriFile).not.toHaveBeenCalled()
    const next = await open(options, method)
    await next.step()
    await next.step('return')
    expect(visualFile).toHaveBeenCalledTimes(2)
    expect(getOriFile).toHaveBeenCalledOnce()
    const files = post.mock.calls.flatMap(([m]) =>
      m.type === 'start' && 'file' in m.job.input ? [m.job.input.file] : [],
    )
    expect(files[0]).toBe(file)
    expect(files[1]).toBe(replacement)
    expect(resources.size).toBe(0)
  },
)

it.each(['deleted', 'missing'] as const)(
  'keeps an open stream when the original becomes %s and checks a new call',
  async (state) => {
    const { step } = await open()
    await step()
    if (state === 'deleted')
      visualFile.mockImplementation(() => {
        throw new PtcError('path_not_found', '素材已删除')
      })
    else visualFile.mockReturnValue({ asset: { ...asset, mediaStatus: 'missing' } })
    await step()
    await step()
    expect(visualFile).toHaveBeenCalledOnce()
    expect(media.getOriFile).toHaveBeenCalledOnce()
    await expect(open()).rejects.toMatchObject({
      code: state === 'deleted' ? 'path_not_found' : 'asset_not_ready',
    })
    expect(resources.size).toBe(0)
    expect(post).toHaveBeenCalledTimes(3)
  },
)

it('rejects a different asset when waiting for readiness before capture', async () => {
  visualFile
    .mockReturnValueOnce({ asset: { ...asset, mediaStatus: 'pending' } })
    .mockReturnValue({ asset: { ...asset, id: 'other' } })
  await expect(open()).rejects.toMatchObject({ code: 'clip_changed' })
  expect(ensureMediaReady).toHaveBeenCalledOnce()
  expect(media.getOriFile).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it('single-image classification accepts pixels without a library lookup', async () => {
  vi.stubGlobal('ImageData', class {})
  post.mockImplementationOnce((_, send) => send(sample(0)))
  await expect(
    invoke({
      name,
      refs: [],
      args: [null],
      pixels: { width: 1, height: 1, data: new Uint8Array(4), layout: 'rgba8' },
    }),
  ).resolves.toEqual({ value: [] })
  expect(visualFile).not.toHaveBeenCalled()
  expect(terminate).toHaveBeenCalledOnce()
})

const config: Config = { name, minScore: 0.5 }
const input: Input = { file, range: options, source: { width: 640, height: 480, rotation: 90 } }
const gpu = () => analyze(config, input, controller.signal, () => {}, current, 'GPU')
it.each(['初始化', '推理'] as const)(
  'restarts GPU on CPU once before delivery on %s',
  async (stage) => {
    post.mockImplementationOnce((_, send) => send({ type: 'error', message: stage }))
    const iterator = gpu()
    expect((await iterator.next()).value).toMatchObject({ frame: 60, delegate: 'CPU' })
    await iterator.return(undefined)
    expect(loadResources).toHaveBeenCalledOnce()
    for (const [command] of post.mock.calls) {
      expect(command.type === 'start' && command.job.input).toBe(input)
    }
    expect(terminate).toHaveBeenCalledTimes(2)
    expect(post.mock.calls.map(([m]) => m.type === 'start' && m.job.delegate)).toEqual([
      'GPU',
      'CPU',
    ])
  },
)
it('never restarts after the first sample or on resource or decoding failure', async () => {
  const iterator = gpu()
  expect((await iterator.next()).value).toMatchObject({ delegate: 'GPU' })
  post.mockImplementationOnce((_, send) => send({ type: 'error', message: '推理' }))
  await expect(iterator.next()).rejects.toMatchObject({ stage: '推理' })
  post.mockImplementationOnce((_, send) => send({ type: 'error', message: '解码' }))
  await expect(gpu().next()).rejects.toMatchObject({ stage: '解码' })
  loadResources.mockRejectedValueOnce(Error('hash'))
  await expect(gpu().next()).rejects.toMatchObject({ stage: '资源加载' })
  expect(post).toHaveBeenCalledTimes(3)
  expect(terminate).toHaveBeenCalledTimes(2)
})

it.each(['resources', 'worker'])(
  'cancels pending %s and closes progress exactly once',
  async (phase) => {
    const start = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<never>()
    if (phase === 'resources')
      loadResources.mockImplementationOnce(() => {
        start.resolve()
        return gate.promise
      })
    else post.mockImplementationOnce(() => start.resolve())
    const { step } = await open()
    const pending = step()
    try {
      await start.promise
      controller.abort()
      await expect(pending).rejects.toBe(controller.signal.reason)
      await resources.dispose()
      await resources.dispose()
      expect(getPtcProgress('vision')).toBeUndefined()
      expect(terminate).toHaveBeenCalledTimes(phase === 'worker' ? 1 : 0)
    } finally {
      if (phase === 'resources') gate.reject(Error('late resource failure'))
    }
  },
)

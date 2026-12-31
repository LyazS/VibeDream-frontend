import { ExecutionResources } from '@/core/agent/ptc/runtime/resources'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invokeVision } from '@/core/agent/ptc/modules/ai/mediapipe'
import { getPtcProgress } from '@/core/agent/ptc/runtime/progress'
import { PtcError } from '@/core/agent/ptc/shared/protocol'
import { VisionCache } from '@/core/mediapipe/cache'
import { analyze } from '@/core/mediapipe/client'
import type { Command, Reply, Config, Input } from '@/core/mediapipe/protocol'
import type { VisionMethod } from '@/core/mediapipe/catalog'

const { loadResources } = vi.hoisted(() => ({ loadResources: vi.fn() }))
// 分析用例直接注入 visualFile，不加载浏览器的文件和附件服务。
vi.mock('@/core/agent/ptc/modules/access', () => ({
  visualSource: () => {
    throw Error('unexpected editor access')
  },
}))
vi.mock('@/core/mediapipe/resources', () => ({ loadResources, versionOf: () => ['v1'] }))
vi.mock('@/core/unifiedStore', () => ({
  useUnifiedStore: () => ({ ensureMediaReady: async () => {} }),
}))

const terminate = vi.fn()
const close = vi.fn()
const post = vi.fn<(command: Command, send: (reply: Reply) => void) => void>()
class WorkerStub {
  onmessage!: (event: { data: Reply }) => void
  terminate = terminate
  postMessage(command: Command) {
    if (command.type === 'close') {
      close()
      this.onmessage({ data: { type: 'closed' } })
    } else post(command, (data) => this.onmessage({ data }))
  }
}
const file = new File([], 'v.mp4')
const path = '/v.mp4'
const media = { width: 640, height: 480, clockwiseRotation: 90, getOriFile: () => file }
const asset = {
  id: 'v',
  mediaType: 'video',
  mediaStatus: 'ready',
  runtime: { bunny: { bunnyMedia: media } },
  duration: 70,
}
const visualFile = vi.fn()
let controller: AbortController
let cache: VisionCache
function invoke(req: Parameters<typeof invokeVision>[0]) {
  return invokeVision(
    req,
    resources,
    visualFile,
    { signal: controller.signal, projectId: 'p', toolCallId: 'vision' },
    current,
    cache,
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
const sample = (frame: number) => ({ type: 'sample' as const, frame, items: [] })
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('Worker', WorkerStub)
  allowed = true
  let index = 0
  post.mockImplementation((command, send) => {
    if (command.type === 'start') index = 60
    send({ type: 'sample', frame: index, items: [] })
    index += 4
  })
  loadResources.mockResolvedValue({})
  visualFile.mockReturnValue({ asset })
  controller = new AbortController()
  resources = new ExecutionResources()
  cache = new VisionCache()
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

it('opens lazily, counts samples and replays only complete identical ranges', async () => {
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
      await expect(step()).resolves.toEqual({ value: { frame, items: [] } })
    await expect(step()).rejects.toMatchObject({ code: 'invalid_handle' })
  }
  expect(post).toHaveBeenCalledTimes(4)
  expect(terminate).toHaveBeenCalledTimes(2)
  await (await open({ ...options, minScore: 0.7 })).step()
  await (await open({ ...options, stop: 66 })).step()
  expect(post).toHaveBeenCalledTimes(6)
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

it.each(['clip_changed', 'unavailable', 'cancelled', 'timeout'])(
  'discards in-flight results on %s',
  async (code) => {
    const stream = await open()
    post.mockImplementationOnce((_, send) => {
      if (code === 'clip_changed') visualFile.mockReturnValue({ asset: { ...asset, id: 'other' } })
      else if (code === 'unavailable') allowed = false
      else controller.abort(new PtcError(code as 'cancelled' | 'timeout', code))
      send(sample(60))
    })
    await expect(stream.step()).rejects.toMatchObject({ code })
    expect(close).toHaveBeenCalledTimes(controller.signal.aborted ? 0 : 1)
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
it('reuses cached rows across decoder rebuilds but rejects a different asset at the path', async () => {
  const { step } = await open()
  for (let i = 0; i < 3; i++) await step()
  visualFile.mockReturnValue({
    asset: { ...asset, source: {}, runtime: { bunny: { bunnyMedia: { ...media } } } },
  })
  const cached = await open()
  await cached.step()
  visualFile.mockReturnValue({ asset: { ...asset, id: 'other' } })
  await expect(cached.step()).rejects.toMatchObject({ code: 'clip_changed' })
  expect(post).toHaveBeenCalledTimes(3)
})

it.each(['deleted', 'missing'] as const)(
  'never replays cached detections after the original becomes %s',
  async (state) => {
    const { step } = await open()
    for (let i = 0; i < 3; i++) await step()
    const cached = await open()
    if (state === 'deleted') {
      visualFile.mockImplementationOnce(() => {
        throw new PtcError('path_not_found', '素材已删除')
      })
    } else {
      visualFile.mockReturnValue({ asset: { ...asset, mediaStatus: 'missing' } })
    }
    await expect(cached.step()).rejects.toMatchObject({
      code: state === 'deleted' ? 'path_not_found' : 'asset_not_ready',
    })
    expect(resources.size).toBe(0)
    expect(post).toHaveBeenCalledTimes(3)
  },
)

const config: Config = { name, minScore: 0.5 }
const input: Input = { file, range: options, source: { width: 640, height: 480, rotation: 90 } }
const gpu = () => analyze(config, input, controller.signal, () => {}, current, 'GPU')
it.each(['初始化', '推理'] as const)(
  'restarts GPU on CPU once before delivery on %s',
  async (stage) => {
    post.mockImplementationOnce((_, send) => send({ type: 'error', stage }))
    const iterator = gpu()
    expect((await iterator.next()).value).toMatchObject({ frame: 60, delegate: 'CPU' })
    await iterator.return(undefined)
    expect(loadResources).toHaveBeenCalledOnce()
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
  post.mockImplementationOnce((_, send) => send({ type: 'error', stage: '推理' }))
  await expect(iterator.next()).rejects.toMatchObject({ stage: '推理' })
  post.mockImplementationOnce((_, send) => send({ type: 'error', stage: '解码' }))
  await expect(gpu().next()).rejects.toMatchObject({ stage: '解码' })
  loadResources.mockRejectedValueOnce(Error('hash'))
  await expect(gpu().next()).rejects.toMatchObject({ stage: '资源加载' })
  expect(post).toHaveBeenCalledTimes(3)
  expect(terminate).toHaveBeenCalledTimes(2)
})

it('evicts least recently used serialized rows and discards oversized candidates', () => {
  const cache = new VisionCache(4)
  for (const key of ['a', 'b', 'c']) {
    if (key === 'c') expect(cache.get('a')).toEqual(['[]'])
    const entry = cache.begin()
    entry.add([])
    entry.commit(key)
  }
  expect(cache.get('b')).toBeUndefined()
  expect(cache.get('a')).toEqual(['[]'])
  const entry = cache.begin()
  for (let i = 0; i < 3; i++) entry.add([])
  entry.commit('large')
  expect(cache.get('large')).toBeUndefined()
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

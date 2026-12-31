import { selectionBox } from '@/core/tracking/segment'
import { beforeEach, expect, it, vi } from 'vitest'
import { analyzeSubject } from '@/core/agent/ptc/modules/ai/tracking'
import { getPtcProgress } from '@/core/agent/ptc/runtime/progress'
import type { TrackingJob, TrackingReply } from '@/core/tracking/workerProtocol'

const { run, terminate } = vi.hoisted(() => ({
  run: vi.fn<(job: TrackingJob, emit: (data: TrackingReply) => void) => void>(),
  terminate: vi.fn(),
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
vi.mock('@/core/tracking/tracking.worker.ts?worker', () => ({
  default: class {
    onmessage!: (event: { data: TrackingReply }) => void
    postMessage(job: TrackingJob) {
      run(job, (data) => this.onmessage({ data }))
    }
    terminate = terminate
  },
}))

const toolCallId = 'track'
const path = '/v.mp4'
const file = new File([], 'v.mp4')
const visualFile = vi.fn()
const media = { width: 200, height: 120, clockwiseRotation: 90, getOriFile: () => file }

beforeEach(() => {
  vi.clearAllMocks()
  visualFile.mockReturnValue({
    path,
    asset: {
      mediaType: 'video',
      id: 'video',
      duration: 25,
      mediaStatus: 'ready',
      runtime: { bunny: { bunnyMedia: media } },
    },
  })
})

function track(options = {}, signal = new AbortController().signal) {
  return analyzeSubject(
    {
      name: 'ai.trackSubject',
      args: [path, { frame: 8, box: [10, 20, 40, 50], ...options }],
      refs: [],
    },
    visualFile,
    { signal, toolCallId },
    () => signal.throwIfAborted(),
  )
}

it.each([
  [{}, 0, 25, undefined],
  [{ direction: 'both', start: 3, stop: 17, stopBelow: 0 }, 3, 17, 0],
  [{ direction: 'forward', start: 3, stop: 17, stopBelow: 0.55 }, 8, 17, 0.55],
  [{ direction: 'backward', start: 3, stop: 17, stopBelow: 1 }, 3, 9, 1],
] as const)('bounds the source frame sweep for %j', async (options, start, end, stopBelow) => {
  run.mockImplementationOnce((_, emit) => {
    emit({ type: 'progress', percent: 40 })
    expect(getPtcProgress(toolCallId)?.percent).toBe(40)
    emit({ type: 'done', result: [] })
  })
  await expect(track(options)).resolves.toEqual([])
  expect(visualFile).toHaveBeenCalledWith(path)
  expect(run.mock.calls[0][0]).toEqual({
    type: 'track',
    pivot: 8,
    span: { start, end },
    stopBelow,
    box: [10, 20, 40, 50],
    source: { width: 200, height: 120, rotation: 90 },
    tier: 'tgtrack-s224',
    file,
  })
  expect(terminate).toHaveBeenCalledOnce()
  expect(getPtcProgress(toolCallId)).toBeUndefined()
})

it.each([-0.01, 1.01, '0.35', null, NaN, Infinity])(
  'rejects stopBelow=%s before starting the worker',
  async (stopBelow) => {
    await expect(track({ stopBelow })).rejects.toMatchObject({ code: 'invalid_range' })
    expect(run).not.toHaveBeenCalled()
    expect(getPtcProgress(toolCallId)).toBeUndefined()
  },
)

it('keeps results through a relink and a decoder rebuild of the same video', async () => {
  run.mockImplementationOnce((_, emit) => {
    const { asset } = visualFile(path)
    visualFile.mockReturnValue({
      path,
      asset: { ...asset, source: {}, runtime: { bunny: { bunnyMedia: { ...media } } } },
    })
    emit({ type: 'done', result: [] })
  })
  await expect(track()).resolves.toEqual([])
  expect(terminate).toHaveBeenCalledOnce()
})

it('discards results if another asset takes the video path while tracking', async () => {
  run.mockImplementationOnce((_, emit) => {
    visualFile.mockReturnValue({ path, asset: { id: 'replacement' } })
    emit({ type: 'done', result: [] })
  })
  await expect(track()).rejects.toMatchObject({ code: 'clip_changed' })
  expect(terminate).toHaveBeenCalledOnce()
  expect(getPtcProgress(toolCallId)).toBeUndefined()
})

it('terminates a pending job on cancellation and removes progress', async () => {
  const controller = new AbortController()
  run.mockImplementationOnce(() => controller.abort())
  await expect(track({}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(terminate).toHaveBeenCalledOnce()
  expect(getPtcProgress(toolCallId)).toBeUndefined()
})

it('keeps unreliable masks out of tracking and pads reliable boxes', () => {
  const alpha = new Uint8Array(400)
  expect(selectionBox(alpha, 20, 20, 1)).toBeNull()
  for (let y = 6; y < 12; y++) alpha.fill(255, y * 20 + 2, y * 20 + 8)
  expect(selectionBox(alpha, 20, 20, 0)).toBeNull()
  expect(selectionBox(alpha, 20, 20, 0.7)).toEqual([0, 4, 10, 10])
  expect(selectionBox(alpha.fill(255), 20, 20, 1)).toBeNull()
})

it('does not start a job for an already aborted request', async () => {
  const signal = AbortSignal.abort()
  await expect(track({}, signal)).rejects.toBe(signal.reason)
  expect(run).not.toHaveBeenCalled()
  expect(terminate).not.toHaveBeenCalled()
})

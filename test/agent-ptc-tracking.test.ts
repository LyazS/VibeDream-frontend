import { beforeEach, expect, it, vi } from 'vitest'
import { analyzeSubject } from '@/core/agent/ptc/tracking'
import { getPtcProgress } from '@/core/agent/ptc/progress'
import type { TrackingJob, TrackingReply } from '@/core/tracking/workerProtocol'

const { run, terminate } = vi.hoisted(() => ({
  run: vi.fn<(job: TrackingJob, emit: (data: TrackingReply) => void) => void>(),
  terminate: vi.fn(),
}))
vi.mock('@/core/agent/tools/viewShared', () => ({}))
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

it('discards results if the source was replaced while tracking', async () => {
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

it('returns null when points identify no subject and uses the original frame coordinates', async () => {
  const image = { width: 4, height: 3, layout: 'gray8' as const, data: new Uint8Array(12) }
  const points = [
    { x: 2.5, y: 1 },
    { x: 3, y: 2, label: 0 },
  ]
  run.mockImplementationOnce((_, emit) => emit({ type: 'done', result: null }))
  const result = await analyzeSubject(
    { name: 'ai.subjectBox', args: [null, points], refs: [], pixels: [image] },
    visualFile,
    { signal: new AbortController().signal, toolCallId },
    () => {},
  )
  expect(result).toBeNull()
  expect(run.mock.calls[0][0]).toEqual({
    type: 'segment',
    image,
    points: [{ x: 2.5, y: 1, label: 1 }, points[1]],
  })
  expect(visualFile).not.toHaveBeenCalled()
  expect(terminate).toHaveBeenCalledOnce()
})

import type { CallContext } from '@/core/agent/ptc/runtime/execution'
import { selectionBox } from '@/core/agent/ptc/ai/tracking/segment'
import { beforeEach, expect, it, vi } from 'vitest'
import { trackSubject } from '@/core/agent/ptc/modules/ai/tracking'
import { getPtcProgress } from '@/core/agent/ptc/runtime/progress'
import { ExecutionResources } from '@/core/agent/ptc/runtime/resources'
import type { TrackingJob } from '@/core/agent/ptc/ai/tracking/workerProtocol'

const { run, terminate } = vi.hoisted(() => ({
  run: vi.fn<(job: TrackingJob, emit: (data: object) => void) => void>(),
  terminate: vi.fn(),
}))
const { visualFile, ensureMediaReady } = vi.hoisted(() => ({
  visualFile: vi.fn(),
  ensureMediaReady: vi.fn(),
}))
vi.mock('@/core/asset/files', () => ({ assetFiles: { visualFile } }))
vi.mock('@/core/agent/ptc/modules/access', () => ({ fileContext: () => ({}) }))
vi.mock('@/core/agent/ptc/ai/tracking/tracking.worker.ts?worker', () => ({
  default: class {
    onmessage!: (event: { data: unknown }) => void
    postMessage({ id, input }: { id: number; input: TrackingJob }) {
      const deliver = this.onmessage
      run(input, (data) => deliver({ data: { ...data, id } }))
    }
    terminate = terminate
  },
}))

const toolCallId = 'track'
const anchor = { frame: 8, box: [10, 20, 40, 50], score: 1 }
const path = '/v.mp4'
const file = new File([], 'v.mp4')
const media = { width: 200, height: 120, clockwiseRotation: 90, getOriFile: vi.fn(() => file) }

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
  return trackSubject(
    {
      method: 'ai.trackSubject',
      execution: {
        signal,
        toolCallId,
        resources: new ExecutionResources(),
        store: { ensureMediaReady },
      },
      assertActive: () => signal.throwIfAborted(),
    } as unknown as CallContext,
    {
      name: 'ai.trackSubject',
      args: [path, { frame: 8, box: [10, 20, 40, 50], ...options }],
      refs: [],
    },
  )
}

it.each([
  [{}, 0, 25, undefined],
  [{ direction: 'both', start: 3, stop: 17, stopBelow: 0 }, 3, 17, 0],
  [{ direction: 'forward', start: 3, stop: 17, stopBelow: 0.55 }, 8, 17, 0.55],
  [{ direction: 'backward', start: 3, stop: 17, stopBelow: 1 }, 3, 9, 1],
] as const)('bounds the source frame sweep for %j', async (options, start, end, stopBelow) => {
  run.mockImplementationOnce((_, emit) => {
    emit({ type: 'progress', event: 40 })
    expect(getPtcProgress(toolCallId)?.percent).toBe(40)
    emit({ type: 'done', result: [anchor] })
  })
  await expect(track(options)).resolves.toEqual({ value: [anchor] })
  expect(visualFile).toHaveBeenCalledWith(expect.anything(), path)
  expect(run.mock.calls[0][0]).toEqual({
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

it('uses the captured file for progress and completion even if the path is taken', async () => {
  run.mockImplementationOnce((job, emit) => {
    expect(job.file).toBe(file)
    visualFile.mockReturnValue({ path, asset: { mediaType: 'image', id: 'replacement' } })
    emit({ type: 'progress', event: 40 })
    emit({ type: 'done', result: [anchor] })
  })
  await expect(track()).resolves.toEqual({ value: [anchor] })
  expect(media.getOriFile).toHaveBeenCalledOnce()
  expect(visualFile).toHaveBeenCalledOnce()
  await expect(track()).rejects.toMatchObject({ code: 'unsupported_asset_type' })
  expect(terminate).toHaveBeenCalledOnce()
  expect(getPtcProgress(toolCallId)).toBeUndefined()
})

it.each([
  { type: 'unknown' },
  { type: 'done' },
  { type: 'done', result: null },
  { type: 'done', result: [] },
  { type: 'done', result: [{ ...anchor, frame: 7 }] },
  { type: 'done', result: [{ ...anchor, score: NaN }] },
  { type: 'done', result: [{ frame: 8 }] },
  { type: 'progress', event: Infinity },
  { type: 'error', message: 42 },
])('rejects a malformed tracking reply %j without looking up a removed asset', async (data) => {
  run.mockImplementationOnce((_, emit) => {
    visualFile.mockImplementation(() => {
      throw Error('removed')
    })
    emit(data)
  })
  await expect(track()).rejects.toMatchObject({ code: 'analysis_failed' })
  expect(visualFile).toHaveBeenCalledOnce()
  expect(media.getOriFile).toHaveBeenCalledOnce()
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

import { afterEach, expect, it, vi } from 'vitest'
import { AnalysisWorker } from '@/core/agent/ptc/ai/runtime/worker'
import { runTask } from '@/core/agent/ptc/ai/runtime/task'
import { runStream } from '@/core/agent/ptc/ai/runtime/stream'
import { validPercent } from '@/core/agent/ptc/ai/runtime/progress'
import { readMasks } from '@/core/agent/ptc/ai/segmentation/client'
import type { StreamJob } from '@/core/agent/ptc/ai/segmentation/streamProtocol'

class Stub {
  postMessage = vi.fn()
  terminate = vi.fn()
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  onmessageerror: (() => void) | null = null
  send(data: unknown) {
    this.onmessage!({ data })
  }
  complete(id: number, result: unknown) {
    this.send({ id, type: 'done', result })
  }
  expectReleased() {
    expect(this.terminate).toHaveBeenCalledOnce()
    expect(this.onmessage).toBeNull()
    expect(this.onerror).toBeNull()
    expect(this.onmessageerror).toBeNull()
  }
}

function setup() {
  const stub = new Stub()
  const create = vi.fn(() => stub as unknown as Worker)
  const controller = new AbortController()
  const options = {
    signal: controller.signal,
    onProgress: vi.fn(),
    validProgress: validPercent,
    valid: (value: number) => Number.isFinite(value),
  }
  return { stub, create, controller, options }
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each([
  null,
  {},
  { id: 0, type: 'done', result: 1 },
  { id: 2, type: 'done', result: 1 },
  { id: 1, type: 'other' },
  { id: 1, type: 'done' },
  { id: 1, type: 'error', message: 12 },
  { id: 1, type: 'progress', event: 101 },
])('rejects a damaged Worker response %j', async (data) => {
  const { stub, create, options } = setup()
  const result = runTask(create, {}, options)
  stub.send(data)
  await expect(result).rejects.toThrow()
  expect(options.onProgress).not.toHaveBeenCalled()
  stub.expectReleased()
})

it('ignores late results, progress and errors on a reused engine and rejects overlap', async () => {
  const { stub, create, options } = setup()
  const worker = new AnalysisWorker(create)
  const first = worker.request('first', options)
  const late = stub.onmessage!
  await expect(worker.request('overlap', options)).rejects.toThrow()
  stub.complete(1, 1)
  await expect(first).resolves.toBe(1)
  const second = worker.request('second', options)
  late({ data: { id: 1, type: 'progress', event: 80 } })
  stub.send({ id: 1, type: 'error', message: 'stale' })
  stub.complete(1, 6)
  stub.send({ id: 2, type: 'progress', event: 20 })
  stub.complete(2, 2)
  await expect(second).resolves.toBe(2)
  expect(options.onProgress.mock.calls).toEqual([[20]])
  expect(stub.postMessage).toHaveBeenCalledTimes(2)
  worker.dispose()
  worker.dispose()
  stub.expectReleased()
})

it('refreshes the idle deadline on progress and detaches listeners on timeout', async () => {
  vi.useFakeTimers()
  const { stub, create, options } = setup()
  const result = runTask(create, {}, { ...options, idleMs: 100 })
  const late = stub.onmessage!
  vi.advanceTimersByTime(99)
  stub.send({ id: 1, type: 'progress', event: 25 })
  vi.advanceTimersByTime(99)
  expect(stub.terminate).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  await expect(result).rejects.toThrow('超时')
  late({ data: { id: 1, type: 'progress', event: 50 } })
  expect(options.onProgress.mock.calls).toEqual([[25]])
  expect(vi.getTimerCount()).toBe(0)
  stub.expectReleased()
})

it('releases a single-use worker before resolving or rejecting the task', async () => {
  for (const outcome of ['complete', 'abort', 'error', 'revoked']) {
    const { stub, create, options, controller } = setup()
    const assertActive = () => {
      if (outcome === 'revoked' && create.mock.calls.length) throw Error('revoked')
    }
    const result = runTask(create, {}, { ...options, assertActive })
    if (outcome === 'complete') {
      stub.complete(1, 42)
      await expect(result).resolves.toBe(42)
    } else {
      if (outcome === 'abort') controller.abort(Error('abort'))
      if (outcome === 'error') stub.send({ id: 1, type: 'error', message: 'error' })
      if (outcome === 'revoked') expect(stub.postMessage).not.toHaveBeenCalled()
      await expect(result).rejects.toThrow(outcome)
    }
    stub.expectReleased()
  }
})

it('keeps each stream lazy, reads exactly on demand and closes on early return', async () => {
  const { stub, create, options } = setup()
  const stream = runStream(create, 'input', 10, options)
  expect(create).not.toHaveBeenCalled()
  const first = stream.next()
  stub.complete(1, 10)
  expect(await first).toEqual({ value: 10, done: false })
  expect(stub.postMessage.mock.calls).toEqual([
    [{ id: 1, input: { type: 'start', job: 'input' } }, []],
  ])
  const next = stream.next()
  expect(stub.postMessage).toHaveBeenLastCalledWith({ id: 2, input: { type: 'next' } }, [])
  stub.complete(2, 11)
  expect(await next).toEqual({ value: 11, done: false })
  const closing = stream.return()
  await Promise.resolve()
  expect(stub.postMessage).toHaveBeenLastCalledWith({ id: 3, input: { type: 'close' } }, [])
  stub.complete(3, null)
  await expect(closing).resolves.toMatchObject({ done: true })
  stub.expectReleased()
})

it.each(['pending', 'between frames'])(
  'interrupts a stream %s and ignores late samples',
  async (phase) => {
    const { stub, create, options, controller } = setup()
    const stream = runStream(create, {}, 2, options)
    const reading = stream.next()
    const late = stub.onmessage!
    if (phase === 'between frames') {
      stub.complete(1, 10)
      await reading
    }
    controller.abort(Error('cancelled'))
    stub.expectReleased()
    late({ data: { id: 1, type: 'done', result: 42 } })
    await expect(phase === 'pending' ? reading : stream.next()).rejects.toBe(
      controller.signal.reason,
    )
    await stream.return()
    expect(stub.postMessage).toHaveBeenCalledTimes(1)
    stub.expectReleased()
  },
)

it('bounds cleanup if a stream fails to acknowledge close', async () => {
  vi.useFakeTimers()
  const { stub, create, options } = setup()
  const stream = runStream(create, {}, 2, options)
  const first = stream.next()
  stub.complete(1, 4)
  await first
  const closing = stream.return()
  await vi.advanceTimersByTimeAsync(1000)
  await closing
  stub.expectReleased()
  expect(vi.getTimerCount()).toBe(0)
})

const job: StreamJob = {
  source: { width: 2, height: 2, rotation: 0 },
  file: new File([], 'original.mp4'),
  range: { start: 1, stop: 3, width: 2, height: 2 },
  model: 'rvm-mobilenetv3',
}
it('reuses the original segmentation File on GPU fallback and never restarts after a sample', async () => {
  const attempts: Stub[] = []
  vi.stubGlobal(
    'Worker',
    class extends Stub {
      constructor() {
        super()
        attempts.push(this)
        this.postMessage.mockImplementation(({ id, input }) => {
          if (input.type === 'close') this.complete(id, null)
          else if (input.type === 'start' && input.job.backend === 'wasm')
            this.complete(id, new Uint8Array(4))
          else this.send({ id, type: 'error', message: 'inference failed' })
        })
      }
    },
  )
  const stream = readMasks(job, new AbortController().signal, vi.fn(), vi.fn(), 'webgpu')
  await expect(stream.next()).resolves.toMatchObject({ done: false })
  await expect(stream.next()).rejects.toThrow('inference failed')
  expect(attempts).toHaveLength(2)
  expect(attempts.map((w) => w.postMessage.mock.calls[0]![0].input.job.backend)).toEqual([
    'webgpu',
    'wasm',
  ])
  for (const worker of attempts) {
    expect(worker.postMessage.mock.calls[0]![0].input.job.file).toBe(job.file)
    worker.expectReleased()
  }
})

it('rejects a corrupt mask without falling back after frame progress', async () => {
  const attempts: Stub[] = []
  vi.stubGlobal(
    'Worker',
    class extends Stub {
      constructor() {
        super()
        attempts.push(this)
        this.postMessage.mockImplementation(({ id }) => {
          this.send({ id, type: 'progress', event: 10 })
          this.complete(id, new Uint8Array(3))
        })
      }
    },
  )
  const progress = vi.fn()
  const stream = readMasks(job, new AbortController().signal, vi.fn(), progress, 'webgpu')
  await expect(stream.next()).rejects.toThrow()
  expect(progress.mock.calls).toEqual([[10]])
  expect(attempts).toHaveLength(1)
  attempts[0]!.expectReleased()
})

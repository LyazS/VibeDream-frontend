import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { loadCachedModelBytes } from '@/core/agent/ptc/ai/onnx/modelCache'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const config = {
  modelId: 'mp-test',
  version: 'fixture',
  sha256: digest('abcd'),
  chunks: ['ab', 'cd'].map((value, i) => ({
    path: '/models/mp-test/' + i,
    size: 2,
    sha256: digest(value),
  })),
}
afterEach(() => vi.unstubAllGlobals())

it('discards corrupt cached bytes, retries only the corrupt chunk and tolerates quota failure', async () => {
  const cache = {
    match: vi.fn(async () => new Response('bad')),
    delete: vi.fn(),
    put: vi.fn().mockRejectedValue(Error('quota')),
  }
  vi.stubGlobal('caches', { open: async () => cache })
  let first = true
  const fetch = vi.fn(async (path: string) => {
    if (path.endsWith('0')) return new Response('ab')
    const value = first ? 'xx' : 'cd'
    first = false
    return new Response(value)
  })
  vi.stubGlobal('fetch', fetch)
  const result = await loadCachedModelBytes(config)
  expect(new TextDecoder().decode(result)).toBe('abcd')
  expect(cache.delete).toHaveBeenCalledOnce()
  expect(cache.put).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledTimes(3)
})
it('checks the final model digest even without Cache Storage', async () => {
  vi.stubGlobal('caches', {
    open: async () => {
      throw Error('blocked')
    },
  })
  vi.stubGlobal('fetch', async (path: string) => new Response(path.endsWith('0') ? 'ab' : 'cd'))
  await expect(loadCachedModelBytes({ ...config, sha256: digest('abce') })).rejects.toThrow(
    '校验失败',
  )
})
it('never retries a cancelled download', async () => {
  const controller = new AbortController()
  const fetch = vi.fn(async () => {
    controller.abort()
    controller.signal.throwIfAborted()
  })
  vi.stubGlobal('fetch', fetch)
  await expect(
    loadCachedModelBytes({ ...config, chunks: [config.chunks[0]!] }, { signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).toHaveBeenCalledOnce()
})

it.each(['match', 'body'])(
  'does not invalidate cached models when cancelled during %s',
  async (phase) => {
    const controller = new AbortController()
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const pause = () => {
      entered.resolve()
      return gate.promise
    }
    const arrayBuffer = vi.fn(async () => {
      if (phase === 'body') await pause()
      return new ArrayBuffer(0)
    })
    const cache = {
      match: async () => {
        if (phase === 'match') await pause()
        return { arrayBuffer }
      },
      delete: vi.fn(),
      put: vi.fn(),
    }
    const fetch = vi.fn()
    vi.stubGlobal('caches', { open: async () => cache })
    vi.stubGlobal('fetch', fetch)
    const job = loadCachedModelBytes(config, { signal: controller.signal })
    try {
      await entered.promise
      controller.abort()
      await expect(job).rejects.toBe(controller.signal.reason)
    } finally {
      gate.resolve()
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(arrayBuffer).toHaveBeenCalledTimes(phase === 'match' ? 0 : 1)
    expect(cache.delete).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  },
)

it('does not publish a model whose integrity check finished after cancellation', async () => {
  const controller = new AbortController()
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const cache = { match: async () => undefined, put: vi.fn(), keys: vi.fn() }
  vi.stubGlobal('caches', { open: async () => cache })
  vi.stubGlobal('fetch', async () => new Response('abcd'))
  const digestBytes = crypto.subtle.digest.bind(crypto.subtle)
  const digestJob = vi
    .spyOn(crypto.subtle, 'digest')
    .mockImplementationOnce(async (algorithm, bytes) => {
      entered.resolve()
      await gate.promise
      return digestBytes(algorithm, bytes)
    })
  try {
    const job = loadCachedModelBytes(
      { ...config, chunks: [{ path: 'model', size: 4 }] },
      { signal: controller.signal },
    )
    await entered.promise
    controller.abort()
    await expect(job).rejects.toBe(controller.signal.reason)
  } finally {
    gate.resolve()
    digestJob.mockRestore()
  }
  expect(cache.put).not.toHaveBeenCalled()
  expect(cache.keys).not.toHaveBeenCalled()
})

it('does not prune other versions after a cancelled cache scan', async () => {
  const controller = new AbortController()
  const gate = Promise.withResolvers<{ url: string }[]>()
  const cache = {
    match: async () => undefined,
    put: vi.fn(),
    keys: vi.fn(() => gate.promise),
    delete: vi.fn(),
  }
  vi.stubGlobal('caches', { open: async () => cache })
  vi.stubGlobal('fetch', async (path: string) => new Response(path.endsWith('0') ? 'ab' : 'cd'))
  await loadCachedModelBytes(config, { signal: controller.signal })
  expect(cache.keys).toHaveBeenCalledOnce()
  controller.abort()
  gate.resolve([{ url: 'http://localhost/__onnx_model_cache__/mp-test/next' }])
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  expect(cache.delete).not.toHaveBeenCalled()
})

it('cancels a stalled model stream and releases the reader lock', async () => {
  const controller = new AbortController()
  const entered = Promise.withResolvers<void>(),
    cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>(
    {
      pull() {
        entered.resolve()
      },
      cancel,
    },
    { highWaterMark: 0 },
  )
  vi.stubGlobal('fetch', async () => new Response(body))
  const pending = loadCachedModelBytes(
    { ...config, chunks: [{ path: 'model', size: 4 }], cache: { enabled: false } },
    { signal: controller.signal },
  )
  await entered.promise
  controller.abort()
  await expect(pending).rejects.toBe(controller.signal.reason)
  expect(cancel).toHaveBeenCalledOnce()
  expect(body.locked).toBe(false)
})

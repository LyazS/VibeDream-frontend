import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { loadCachedModelBytes } from '@/core/onnx/modelCache'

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

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { grep } from '@/core/agent/ptc/modules/catalog'

const files = vi.hoisted(() => ({ scan: vi.fn(), readSource: vi.fn() }))
vi.mock('@/core/asset/files', () => ({ assetFiles: files }))
vi.mock('@/core/asset/files/libraryFileView', () => ({
  parseLibraryPath: () => ({ segments: [] }),
}))
vi.mock('@/core/asset/files/text', () => ({ textFormats: ['text.txt'] }))
vi.mock('@/core/agent/skills/internalLibrary', () => ({ isInternalPath: () => false }))

const terminate = vi.fn()
const context = (signal: AbortSignal) => ({ signal }) as Parameters<typeof grep>[0]
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'Worker',
    class {
      terminate = terminate
      onmessage?: (event: unknown) => void
      postMessage() {
        this.onmessage?.({ data: { hits: [{ line: 1, text: 'x' }], more: false } })
      }
    },
  )
  files.scan.mockResolvedValue(
    ['/a.txt', '/b.txt'].map((path) => ({ path, kind: 'file', format: 'text.txt' })),
  )
})
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it.each(['scan', 'read'])(
  'returns partial results and stops the pending %s on the local grep deadline',
  async (stage) => {
    const script = new AbortController()
    const stalled = new Promise<never>(() => {})
    if (stage === 'scan') files.scan.mockReturnValueOnce(stalled)
    else files.readSource.mockResolvedValueOnce({ content: 'x' }).mockReturnValueOnce(stalled)
    const pending = grep(context(script.signal), 'x', {
      timeoutMs: 1000,
    })
    await vi.advanceTimersByTimeAsync(1000)
    const count = stage === 'scan' ? 0 : 1
    expect(await pending).toMatchObject({
      stopReason: 'timeout',
      truncated: true,
      matchCount: count,
      scanned: { files: count },
    })
    expect(files.scan.mock.calls[0]![0].signal.aborted).toBe(true)
    if (stage === 'read') expect(files.readSource.mock.calls[1]![0].signal.aborted).toBe(true)
    expect(script.signal.aborted).toBe(false)
    expect(terminate).toHaveBeenCalledTimes(count)
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('propagates script cancellation during grep and clears its timer and Worker', async () => {
  const script = new AbortController()
  files.readSource
    .mockResolvedValueOnce({ content: 'x' })
    .mockReturnValueOnce(new Promise<never>(() => {}))
  const pending = grep(context(script.signal), 'x')
  await vi.advanceTimersByTimeAsync(0)
  script.abort()
  await expect(pending).rejects.toBe(script.signal.reason)
  expect(terminate).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['listing', 'read', 'skip'])(
  'enforces the elapsed deadline during %s before the timeout task runs',
  async (stage) => {
    const { signal } = new AbortController()
    const now = vi.spyOn(performance, 'now').mockReturnValue(10)
    if (stage === 'listing') {
      files.scan.mockImplementationOnce(() => {
        now.mockReturnValue(1010)
        return []
      })
    } else {
      files.readSource.mockImplementationOnce(() => {
        now.mockReturnValue(1010)
        if (stage === 'skip') throw Error('cannot read')
        return { content: 'x' }
      })
    }
    try {
      const result = await grep(context(signal), 'x', {
        timeoutMs: 1000,
      })
      expect(result).toMatchObject({ stopReason: 'timeout', truncated: true, matchCount: 0 })
      expect(files.readSource).toHaveBeenCalledTimes(stage === 'listing' ? 0 : 1)
      expect(terminate).not.toHaveBeenCalled()
      expect(signal.aborted).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      now.mockRestore()
    }
  },
)

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { glob, grep } from '@/core/agent/ptc/modules/catalog'

const files = vi.hoisted(() => ({ scan: vi.fn(), readSource: vi.fn() }))
vi.mock('@/core/asset/files', () => ({ assetFiles: files }))
vi.mock('@/core/asset/files/libraryFileView', () => ({
  parseLibraryPath: () => ({ segments: [] }),
}))
vi.mock('@/core/asset/files/text', () => ({ textFormats: ['text.txt'] }))
vi.mock('@/core/agent/skills/internalLibrary', () => ({ isInternalPath: () => false }))

const terminate = vi.fn()
const replies: unknown[] = []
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
  files.scan.mockResolvedValue({
    root: '/',
    items: ['/a.txt', '/b.txt'].map((path) => ({
      path,
      kind: 'file',
      format: 'text.txt',
      assetId: path,
    })),
  })
})
afterEach(() => {
  replies.length = 0
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it.each(['count', 'files_with_matches', 'content'])(
  'limits grep replies to requested %s data and preserves truncation',
  async (outputMode) => {
    const worker = {
      onmessage: undefined as undefined | ((e: unknown) => void),
      postMessage(data: unknown) {
        replies.push(data)
      },
    }
    vi.stubGlobal('self', worker)
    vi.resetModules()
    await import('@/core/agent/ptc/modules/grep.worker')
    vi.stubGlobal(
      'Worker',
      class {
        onmessage?: (event: unknown) => void
        terminate = terminate
        postMessage(data: unknown) {
          worker.onmessage!({ data })
          this.onmessage!({ data: replies.at(-1) })
        }
      },
    )
    files.readSource
      .mockResolvedValueOnce({ content: 'x\nx\ny' })
      .mockResolvedValueOnce({ content: 'a\nx\nb\nx' })
    const result = await grep(context(new AbortController().signal), 'x', {
      outputMode,
      contextLines: 3,
      maxMatches: 3,
    })
    expect(result).toMatchObject({ matchCount: 3, truncated: true, stopReason: 'max_matches' })
    if (outputMode === 'content') {
      expect(result.matches).toHaveLength(3)
      expect(result.matches[2]).toEqual({
        path: '/b.txt',
        line: 2,
        text: 'x',
        context: { before: ['a'], after: ['b', 'x'] },
      })
    } else {
      expect(replies).toEqual([
        { count: 2, more: false },
        { count: 1, more: true },
      ])
      expect(result.matches).toEqual(
        outputMode === 'count'
          ? [
              { path: '/a.txt', count: 2 },
              { path: '/b.txt', count: 1 },
            ]
          : ['/a.txt', '/b.txt'],
      )
    }
    expect(terminate).toHaveBeenCalledOnce()
  },
)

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
        return { root: '/', items: [] }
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

it('sorts only matching paths before truncating glob and before reading grep candidates', async () => {
  const ctx = context(new AbortController().signal)
  const items = ['/z.txt', '/z.mp4', '/a.txt', '/a.mp4', '/b.txt'].map((path) => ({
    kind: 'file',
    path,
    format: path.endsWith('.txt') ? 'text.txt' : 'media.mp4',
    assetId: path,
    family: path.endsWith('.txt') ? 'text' : 'media',
  }))
  files.scan.mockResolvedValue({ root: '/', items })
  files.readSource.mockResolvedValue({ content: 'x' })
  const compare = vi.spyOn(String.prototype, 'localeCompare')
  try {
    const selected = await glob(ctx, 'a.txt')
    expect(compare).not.toHaveBeenCalled()
    expect(selected.entries.map((e) => e.path)).toEqual(['/a.txt'])
    const limited = await glob(ctx, '*.txt', { limit: 2 })
    expect(limited.entries.map((e) => e.path)).toEqual(['/a.txt', '/b.txt'])
    expect(limited.truncated).toBe(true)
    const hits = await grep(ctx, 'x', { maxMatches: 2 })
    expect(hits.stopReason).toBe('max_matches')
    expect(files.readSource.mock.calls.map((call) => call[1])).toEqual(['/a.txt', '/b.txt'])
    expect(compare.mock.calls.every(([other]) => other.endsWith('.txt'))).toBe(true)
  } finally {
    compare.mockRestore()
  }
})

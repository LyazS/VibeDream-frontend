import { beforeEach, expect, it, vi } from 'vitest'
import { searchMedia } from '@/core/agent/services/mediaIndexService'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'

const { task, upload, exportImage } = vi.hoisted(() => ({
  task: vi.fn(),
  upload: vi.fn(),
  exportImage: vi.fn(),
}))
vi.mock('@/core/ai-tasks/taskApi', () => ({ runAiTask: task }))
vi.mock('@/core/utils/cfBailianTempFileUploader', () => ({
  CfBailianTempFileUploader: { uploadBlob: upload },
}))
vi.mock('@/core/utils/mediaExporter', () => ({ exportMediaItem: exportImage }))
vi.mock('@/core/mediabunny/bunny-clip', () => ({}))
vi.mock('@/utils/fetchClient', () => ({}))
vi.mock('@/core/bunnyUtils/thumbUtils', () => ({}))

function setup() {
  const index = (id: string) => ({
    indexStatus: 'completed',
    assetId: 'asset-' + id,
    manifestId: 'manifest-' + id,
    indexedAt: '2026-01-01',
  })
  const items = ['a', 'b', 'c', 'd'].map((id) => ({
    id,
    name: id + '.png',
    mediaType: 'image',
    mediaStatus: 'ready',
    runtime: {},
    metadata: { indexing: id === 'a' ? undefined : index(id) },
  }))
  const current = new Map(items.map((item) => [item.id, item]))
  const ensureMediaIndexing = vi.fn(async (id: string) => {
    current.get(id)!.metadata.indexing = index(id)
  })
  const controller = new AbortController()
  const input = {
    projectId: 'project',
    query: '  red  ',
    ensureMediaIndexing,
    getMediaItem: (id: string) => current.get(id) as unknown as UnifiedMediaItemData | undefined,
    mediaItems: items as unknown as UnifiedMediaItemData[],
    t: (key: string) => key,
    signal: controller.signal,
    onProgress: vi.fn(),
    onIndexingProgress: vi.fn(),
  }
  task
    .mockImplementationOnce(async () => ({
      taskId: 'r',
      result: {
        results: items.map(({ id }) => ({
          point_id: id,
          asset_id: index(id).assetId,
          manifest_id: index(id).manifestId,
          media_kind: 'image',
          segment: null,
        })),
      },
    }))
    .mockImplementationOnce(async () => ({
      taskId: 's',
      result: {
        results: items.map(({ id }, i) => ({
          point_id: id,
          rerank_score: 0.99 - i * 0.1,
        })),
      },
    }))
  const verdicts = ['relevant', 'uncertain', 'irrelevant', 'error'].map((verdict, i) => ({
    point_id: items[i].id,
    verdict,
    reason: 'evidence',
  }))
  return { input, current, controller, verdicts }
}
beforeEach(() => {
  task.mockReset()
  upload.mockReset().mockResolvedValue({ success: true, uploadRef: 'ref' })
  exportImage.mockReset().mockResolvedValue(new Blob(['image']))
})

it('indexes only unresolved assets and returns verified hits with current names and evidence', async () => {
  const { input, current, verdicts } = setup()
  task.mockImplementationOnce(async () => {
    current.get('a')!.name = 'renamed.png'
    return { result: { results: verdicts.reverse() } }
  })
  const response = await searchMedia(input)
  expect(input.ensureMediaIndexing.mock.calls).toEqual([['a']])
  expect(input.onIndexingProgress.mock.calls).toEqual([
    [0, 1, 0],
    [1, 1, 0],
  ])
  expect(input.onProgress.mock.calls).toEqual([
    ['indexing', 0, 4],
    ['indexing', 1, 4],
    ['retrieval', 1, 4],
    ['retrieval', 2, 4],
    ['rerank', 2, 4],
    ['rerank', 3, 4],
    ['validate', 3, 4],
    ['validate', 4, 4],
  ])
  expect(
    task.mock.calls.map(([name, params, { signal }]) => [
      name,
      params.query,
      params.top_k,
      signal === input.signal,
    ]),
  ).toEqual([
    ['media.retrieval', 'red', 30, true],
    ['media.rerank', 'red', 5, true],
    ['media.validate', 'red', 5, true],
  ])
  expect(task.mock.calls[1][1].retrieval_task_id).toBe('r')
  expect(task.mock.calls[2][1].rerank_task_id).toBe('s')
  expect(upload.mock.calls.every((call) => call[3] === input.signal)).toBe(true)
  expect(response).toMatchObject({
    error: '',
    results: [
      {
        localMediaId: 'a',
        mediaName: 'renamed.png',
        validation_result: { verdict: 'relevant', reason: 'evidence' },
      },
      { localMediaId: 'b', validation_result: { verdict: 'uncertain' } },
    ],
  })
})

it('filters assets deleted or reindexed while validation is pending', async () => {
  const { input, current, verdicts } = setup()
  task.mockImplementationOnce(async () => {
    current.delete('a')
    current.get('b')!.metadata.indexing!.manifestId = 'new'
    return { result: { results: verdicts } }
  })
  expect(await searchMedia({ ...input, topK: 40 })).toEqual({
    results: [],
    error: '',
    removedCount: 2,
  })
  expect(task.mock.calls[1][1].top_k).toBe(10)
})

it.each(['missing', 'duplicate', 'invalid'])('rejects %s validation data', async (fault) => {
  const { input, verdicts } = setup()
  if (fault === 'missing') verdicts.pop()
  if (fault === 'duplicate') verdicts.push(verdicts[0])
  if (fault === 'invalid') verdicts[0].verdict = 'unknown'
  task.mockResolvedValueOnce({ result: { results: verdicts } })
  expect(await searchMedia(input)).toMatchObject({
    results: [],
    error: 'aiPanel.search.validationFailed',
  })
})

it('stops waiting for shared indexing without starting retrieval or reporting late progress', async () => {
  const { input, controller } = setup()
  let finish!: () => void
  input.ensureMediaIndexing.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  const search = searchMedia(input)
  controller.abort()
  await expect(search).rejects.toMatchObject({ name: 'AbortError' })
  finish()
  await Promise.resolve()
  expect(input.onIndexingProgress.mock.calls).toEqual([[0, 1, 0]])
  expect(task).not.toHaveBeenCalled()
})

it('does not submit another task after cancellation during candidate upload', async () => {
  const { input, controller } = setup()
  upload.mockImplementationOnce(async () => {
    controller.abort()
    throw controller.signal.reason
  })
  await expect(searchMedia(input)).rejects.toMatchObject({ name: 'AbortError' })
  expect(task).toHaveBeenCalledOnce()
  expect(upload).toHaveBeenCalledOnce()
})

it('stops on failed indexing and reports a completed and failed count', async () => {
  const { input } = setup()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    input.ensureMediaIndexing.mockRejectedValueOnce(new Error('index unavailable'))
    const result = await searchMedia(input)
    expect(result.error).toContain('index unavailable')
    expect(input.onIndexingProgress.mock.calls).toEqual([
      [0, 1, 0],
      [1, 1, 1],
    ])
    expect(task).not.toHaveBeenCalled()
  } finally {
    warn.mockRestore()
  }
})

it('does not validate a media item replaced while reranking', async () => {
  const { input, current } = setup()
  input.onProgress.mockImplementation((stage, completed) => {
    if (stage === 'rerank' && completed === 3) current.clear()
  })
  const result = await searchMedia(input)
  expect(result).toEqual({ results: [], removedCount: 4, error: '' })
  expect(task).toHaveBeenCalledTimes(2)
})

it('aborts an outstanding retrieval even when the task settles later', async () => {
  const { input, controller } = setup()
  let finish!: () => void
  task.mockReset().mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ result: { results: [] } })
      }),
  )
  const pending = searchMedia(input)
  await vi.waitFor(() => expect(task).toHaveBeenCalledOnce())
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  finish()
  await Promise.resolve()
  expect(input.onProgress).toHaveBeenLastCalledWith('retrieval', 1, 4)
  expect(upload).not.toHaveBeenCalled()
})

/** 覆盖素材与时间轴观察的参数预算、裁剪、抽帧去重、快照复用和取消清理。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { executeViewMedia } from '@/core/agent/tools/viewMedia'
import { executeViewTimeline } from '@/core/agent/tools/viewTimeline'
import { createToolRuntime } from '@/core/agent/runtime/ToolRuntime'
import { viewContactSheetGrid, viewSampleFrames } from '@/core/agent/tools/viewShared'
import { visualCrop } from '@/core/agent/services/agentImageService'
import type { ToolExecutionContext } from '@/core/agent/tools/types'
import { AgentSessionStore } from '@/core/agent/runtime/AgentSessionStore'
import { agentImageFixture } from './helpers/agent-files'

const mocks = vi.hoisted(() => ({
  getMediaItem: vi.fn(),
  ensureMediaReady: vi.fn(),
  createCapture: vi.fn(),
  render: vi.fn(),
  dispose: vi.fn(),
  readAttachment: vi.fn(),
  draw: vi.fn(),
  sampleDraw: vi.fn(),
  sampleClose: vi.fn(),
  bitmapClose: vi.fn(),
  fillText: vi.fn(),
}))
vi.mock('@/core/unifiedStore', () => ({
  useUnifiedStore: () => ({
    projectId: 'project',
    totalDurationFrames: 300,
    getMediaItem: mocks.getMediaItem,
    ensureMediaReady: mocks.ensureMediaReady,
    createTimelineFrameCaptureSession: mocks.createCapture,
  }),
}))
vi.mock('@/core/agent/tools/libraryFileView', () => ({
  resolveLibraryEntry: (path: string) => {
    const media = mocks.getMediaItem(path.slice(1))
    if (!media) throw new Error(`path_not_found: ${path}`)
    return { kind: 'asset', asset: media, path, parentPath: '/', owner: 'library' }
  },
}))
vi.mock('@/core/managers/filesystem/fileSystemService', async () => ({
  fileSystemService: {
    ...(await import('./helpers/agent-files')).agentFileSystem,
    readAgentAttachment: mocks.readAttachment,
  },
}))
let controller: AbortController,
  context: ToolExecutionContext,
  staged: Array<{ description: string; width: number; height: number; blob: Blob }>
const bitmap = { width: 4000, height: 2000, close: mocks.bitmapClose }
/** 用非零起始时间及低帧率模拟视频，验证相对时间换算与实际帧去重。 */
function video() {
  return {
    id: 'video',
    family: 'media',
    mediaType: 'video',
    mediaStatus: 'ready',
    duration: 300,
    name: 'Source',
    runtime: {
      bunny: {
        bunnyMedia: {
          getVideoDisplayRange: vi.fn().mockResolvedValue({ start: 2, end: 12 }),
          videoSamplesAtTimestamps: () => vi.fn(),
          audioBuffersFunc: () => null,
          audioSamplesFunc: () => null,
          videoGetSample: () =>
            vi.fn(async (at: number) => ({
              timestamp: Math.floor((at - 2) * 2) / 2 + 2,
              duration: 0.5,
              displayWidth: 1920,
              displayHeight: 1080,
              drawWithFit: mocks.sampleDraw,
              close: mocks.sampleClose,
            })),
        },
      },
    },
  }
}
beforeEach(() => {
  vi.clearAllMocks()
  controller = new AbortController()
  staged = []
  context = {
    toolCallId: 'call',
    userId: 'user',
    projectId: 'project',
    sessionId: 'session',
    modelCallId: 'model',
    signal: controller.signal,
    isCurrent: () => true,
    stageImage: (image) => {
      staged.push(image)
      return { type: 'image', image: { id: `observed_${staged.length}` } }
    },
  }
  mocks.ensureMediaReady.mockResolvedValue(undefined)
  mocks.createCapture.mockReturnValue({ renderToCanvas: mocks.render, dispose: mocks.dispose })
  mocks.render.mockResolvedValue({ width: 1920, height: 1080 })
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap))
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => context,
        toBlob: (done: BlobCallback) => done(new Blob(['encoded'], { type: 'image/webp' })),
      }
      const context = {
        canvas,
        clearRect: vi.fn(),
        drawImage: mocks.draw,
        fillRect: vi.fn(),
        fillText: mocks.fillText,
      }
      return canvas
    },
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([
  {},
  { source: { kind: 'asset', path: '/m', attachmentId: 'a' } },
  { source: { kind: 'asset', path: '/m' }, unknown: true },
  { source: { kind: 'asset', path: '/m' }, at: '00:00:00+30' },
  {
    source: { kind: 'asset', path: '/m' },
    at: '00:00:00+00',
    timeRange: { start: '00:00:00+00', end: '00:00:01+00' },
  },
  {
    source: { kind: 'asset', path: '/m' },
    region: { x: 0.9, y: 0, width: 0.2, height: 1 },
  },
])('rejects malformed or ambiguous view arguments before source work: %j', async (args) => {
  const result = await executeViewMedia(args, context)
  expect(result.success).toBe(false)
  expect(result.output).toContain('invalid_arguments')
  expect(mocks.ensureMediaReady).not.toHaveBeenCalled()
})

it('rejects the legacy items array and ambiguous timing for both view tools', async () => {
  const runtime = createToolRuntime()
  for (const name of ['view_media', 'view_timeline'])
    expect(() =>
      runtime.validate({ id: 'c', name, args: { items: [{ at: '00:00:00+00' }] } }),
    ).toThrow()
  expect(() =>
    runtime.validate({
      id: 'c',
      name: 'view_timeline',
      args: { at: '00:00:00+00', timeRange: { start: '00:00:00+00', end: '00:00:01+00' } },
    }),
  ).toThrow()
  expect(() => runtime.validate({ id: 'c', name: 'view_timeline', args: {} })).toThrow()
  expect(() =>
    runtime.validate({ id: 'c', name: 'view_timeline', args: { at: '00:00:00+00' } }),
  ).not.toThrow()
  // 旧的 items 数组现在是未知字段，必须在读取来源前被拒绝。
  const result = await executeViewMedia(
    { items: [{ source: { kind: 'attachment', attachmentId: 'a' } }] },
    context,
  )
  expect(result.output).toContain('invalid_arguments')
  expect(mocks.getMediaItem).not.toHaveBeenCalled()
})

it('uses a near-square grid and labels each rendered frame below its tile', async () => {
  expect(viewContactSheetGrid(2)).toEqual({ rows: 2, columns: 2 })
  expect(viewContactSheetGrid(17)).toEqual({ rows: 4, columns: 5 })
  expect(viewContactSheetGrid(25)).toEqual({ rows: 5, columns: 5 })

  await executeViewTimeline(
    { timeRange: { start: '00:00:01+00', end: '00:00:02+00', frameCount: 2 } },
    context,
  )
  expect(mocks.fillText).toHaveBeenCalledWith('00:00:01+00', expect.any(Number), expect.any(Number))
  expect(mocks.fillText).toHaveBeenCalledWith('00:00:01+29', expect.any(Number), expect.any(Number))
})

/** 派生规则：近正方形优先、空格有轻微惩罚、并列取更多列；用来守住 1～25 的查表结果。 */
function deriveContactSheetGrid(frameCount: number): { rows: number; columns: number } {
  let best: { rows: number; columns: number; score: number; unused: number } | undefined
  for (let rows = 1; rows <= 5; rows += 1) {
    for (let columns = 1; columns <= 5; columns += 1) {
      const cells = rows * columns
      if (cells < frameCount) continue
      const unused = cells - frameCount
      const score = Math.abs(Math.log(columns / rows)) + unused * 0.22
      if (
        !best ||
        score < best.score - 1e-9 ||
        (Math.abs(score - best.score) <= 1e-9 &&
          (unused < best.unused || (unused === best.unused && columns > best.columns)))
      )
        best = { rows, columns, score, unused }
    }
  }
  return { rows: best!.rows, columns: best!.columns }
}

it('keeps the contact sheet grid table consistent with its derivation rule', () => {
  for (let frameCount = 1; frameCount <= 25; frameCount += 1)
    expect(viewContactSheetGrid(frameCount)).toEqual(deriveContactSheetGrid(frameCount))
  expect(() => viewContactSheetGrid(0)).toThrow()
  expect(() => viewContactSheetGrid(26)).toThrow()
  expect(() => viewContactSheetGrid(3.5)).toThrow()
})

it('rounds crop boundaries outward in original oriented display coordinates', async () => {
  expect(visualCrop(101, 51, { x: 0.5, y: 0.5, width: 0.001, height: 0.001 })).toEqual({
    x: 50,
    y: 25,
    width: 1,
    height: 1,
  })
  const media = {
    id: 'photo',
    name: 'Photo',
    family: 'media',
    mediaType: 'image',
    mediaStatus: 'ready',
    runtime: { bunny: { imageClip: bitmap } },
  }
  mocks.getMediaItem.mockReturnValue(media)
  const result = await executeViewMedia(
    {
      source: { kind: 'asset', path: '/photo' },
      region: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
    },
    context,
  )
  expect(result).toMatchObject({
    success: true,
    output: '',
    attachIds: [{ type: 'image', image: { id: 'observed_1' } }],
  })
  expect(mocks.draw).toHaveBeenCalledWith(bitmap, 2000, 1000, 2000, 1000, 0, 0, 2000, 1000)
  expect(staged[0]!.description).toContain('x=0.5')
  expect(mocks.bitmapClose).not.toHaveBeenCalled()
})

it('uses committed user references and original orientation for attachment observations', async () => {
  const image = agentImageFixture('a', 'user', 'project')
  const read = vi
    .spyOn(AgentSessionStore.prototype, 'readImage')
    .mockResolvedValue({ ...image, recordKind: 'user_attachment' } as never)
  mocks.readAttachment.mockResolvedValue(new Blob(['original'], { type: 'image/jpeg' }))
  const result = await executeViewMedia(
    { source: { kind: 'attachment', attachmentId: 'a' } },
    context,
  )
  expect(result.success).toBe(true)
  expect(read).toHaveBeenCalledWith({ id: 'session', userId: 'user', projectId: 'project' }, 'a', {
    requireUserReference: true,
  })
  expect(createImageBitmap).toHaveBeenCalledWith(expect.any(Blob), {
    imageOrientation: 'from-image',
  })
  expect(mocks.bitmapClose).toHaveBeenCalledOnce()
  expect(staged[0]).toMatchObject({ width: 2048, height: 1024 })
})

it('samples half-open editing ticks, deduplicates actual video frames and labels requested timecodes', async () => {
  expect(
    viewSampleFrames(
      { timeRange: { start: '00:00:10+00', end: '00:00:13+00', frameCount: 3 } },
      400,
    ),
  ).toEqual([300, 345, 389])
  expect(
    viewSampleFrames({ timeRange: { start: '00:00:00+00', end: '00:00:00+01' } }, 300),
  ).toEqual([0])
  mocks.getMediaItem.mockReturnValue(video())
  const result = await executeViewMedia(
    {
      source: { kind: 'asset', path: '/video' },
      timeRange: { start: '00:00:00+00', end: '00:00:00+10' },
    },
    context,
  )
  expect(result.success).toBe(true)
  expect(result.attachIds).toHaveLength(1)
  expect(result.output).toContain('请求 9 帧，去重后实际绘制 1 帧')
  expect(result.output).toContain('网格 1×1')
  expect(staged[0]!.description).toContain('视频 contact sheet')
  expect(mocks.sampleDraw).toHaveBeenCalledOnce()
  expect(mocks.sampleClose).toHaveBeenCalledTimes(9)
})

it('rounds decoder duration boundaries before validating an exact end timecode', async () => {
  const media = video(),
    bunny = media.runtime.bunny.bunnyMedia
  bunny.getVideoDisplayRange = vi.fn().mockResolvedValue({ start: 0, end: 8.2 })
  bunny.videoGetSample = () =>
    vi.fn(async (at: number) => ({
      timestamp: Math.floor(at * 2) / 2,
      duration: 0.5,
      displayWidth: 1920,
      displayHeight: 1080,
      drawWithFit: mocks.sampleDraw,
      close: mocks.sampleClose,
    }))
  mocks.getMediaItem.mockReturnValue(media)
  const result = await executeViewMedia(
    {
      source: { kind: 'asset', path: '/video' },
      timeRange: { start: '00:00:00+00', end: '00:00:08+06', frameCount: 2 },
    },
    context,
  )
  expect(result.success).toBe(true)
  expect(result.output).not.toContain('time_out_of_range')
})

it('drops the whole range when any necessary frame fails', async () => {
  const media = video(),
    bunny = media.runtime.bunny.bunnyMedia
  bunny.videoGetSample = () =>
    vi
      .fn()
      .mockResolvedValueOnce({
        timestamp: 2,
        duration: 1,
        displayWidth: 10,
        displayHeight: 10,
        drawWithFit: mocks.sampleDraw,
        close: mocks.sampleClose,
      })
      .mockResolvedValue(null)
  mocks.getMediaItem.mockReturnValue(media)
  const result = await executeViewMedia(
    {
      source: { kind: 'asset', path: '/video' },
      timeRange: { start: '00:00:00+00', end: '00:00:02+00', frameCount: 2 },
    },
    context,
  )
  expect(result.success).toBe(false)
  expect(result.output).toContain('frame_unavailable')
  expect(staged).toEqual([])
})

it('reports an unreadable target as a single failure without staging an image', async () => {
  mocks.getMediaItem.mockReturnValue(undefined)
  const result = await executeViewMedia({ source: { kind: 'asset', path: '/missing' } }, context)
  expect(result.success).toBe(false)
  expect(result.output).toContain('path_not_found')
  expect(staged).toEqual([])
})

it.each([
  { source: { kind: 'asset', path: '/video' } },
  { source: { kind: 'asset', path: '/video' }, at: '00:00:10+00' },
  {
    source: { kind: 'asset', path: '/video' },
    timeRange: { start: '00:00:02+00', end: '00:00:01+00' },
  },
])('rejects missing time and out-of-range video targets: %j', async (args) => {
  mocks.getMediaItem.mockReturnValue(video())
  expect((await executeViewMedia(args, context)).success).toBe(false)
  expect(staged).toEqual([])
})

it('observes one timeline range per call from a single composition snapshot', async () => {
  const result = await executeViewTimeline(
    { timeRange: { start: '00:00:01+00', end: '00:00:02+00', frameCount: 2 } },
    context,
  )
  expect(result.attachIds).toHaveLength(1)
  expect(mocks.createCapture).toHaveBeenCalledOnce()
  expect(mocks.render.mock.calls.map(([frame]) => frame)).toEqual([30, 59])
  expect(staged[0]!.description).toContain('当前工程时间轴 contact sheet')
  expect(result.output).toContain('时间范围 [00:00:01+00, 00:00:02+00)')
  expect(result.output).toContain('网格 2×2')
  expect(mocks.dispose).toHaveBeenCalledOnce()
})

it('returns one composed frame for a timeline point observation', async () => {
  const result = await executeViewTimeline({ at: '00:00:00+00' }, context)
  expect(result.attachIds).toHaveLength(1)
  expect(mocks.render.mock.calls.map(([frame]) => frame)).toEqual([0])
  expect(staged[0]!.description).toContain('当前工程时间轴，at=00:00:00+00')
  expect(mocks.dispose).toHaveBeenCalledOnce()
})

it('cancels a pending native video decode promptly and closes its late sample', async () => {
  let resolve!: (value: unknown) => void
  const pending = new Promise((done) => {
      resolve = done
    }),
    media = video()
  media.runtime.bunny.bunnyMedia.videoGetSample = vi.fn(() => vi.fn().mockReturnValue(pending))
  mocks.getMediaItem.mockReturnValue(media)
  const running = executeViewMedia(
    { source: { kind: 'asset', path: '/video' }, at: '00:00:00+00' },
    context,
  )
  await vi.waitFor(() => expect(media.runtime.bunny.bunnyMedia.videoGetSample).toHaveBeenCalled())
  await Promise.resolve()
  await Promise.resolve()
  controller.abort()
  expect((await running).output).toContain('cancelled')
  // 原生解码在取消后才返回，迟到的视频帧仍须关闭且不能进入结果。
  resolve({ close: mocks.sampleClose })
  await vi.waitFor(() => expect(mocks.sampleClose).toHaveBeenCalledOnce())
  expect(staged).toEqual([])
})

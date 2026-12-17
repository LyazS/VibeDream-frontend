/** 覆盖素材与时间轴观察的参数预算、裁剪、抽帧去重、快照复用和取消清理。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { executeViewMedia } from '@/core/agent/tools/viewMedia'
import { executeViewTimeline } from '@/core/agent/tools/viewTimeline'
import { createToolRuntime } from '@/core/agent/runtime/ToolRuntime'
import { viewContactSheetGrid, viewSampleFrames } from '@/core/agent/tools/viewShared'
import { displayArea, rulerStep } from '@/core/agent/services/visualDrawing'
import { viewZoomTool, markPointTool } from '@/core/agent/tools/viewDetail'
import { isVisualObservation, timelineCoordinates, type Box } from '@/core/agent/visualObservation'
import type { ToolImageInput } from '@/core/agent/tools/types'
import type { ToolExecutionContext } from '@/core/agent/tools/types'
import { AgentSessionStore } from '@/core/agent/runtime/AgentSessionStore'
import { agentImageFixture } from './helpers/agent-files'

const mocks = vi.hoisted(() => ({
  effects: [] as Array<{ effectDirectoryId: string; runtime: { recompileId?: string } }>,
  tracks: [{ id: 't', isVisible: true }],
  size: { width: 1920, height: 1080 },
  moveTo: vi.fn(),
  getImageData: vi.fn(),
  arc: vi.fn(),
  closePath: vi.fn(),
  getMediaItem: vi.fn(),
  ensureMediaReady: vi.fn(),
  prepareCapture: vi.fn(),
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
    videoResolution: mocks.size,
    tracks: mocks.tracks,
    timelineItems: [],
    customEffectItems: mocks.effects,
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
let controller: AbortController, context: ToolExecutionContext, staged: ToolImageInput[]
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
              draw: mocks.sampleDraw,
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
  mocks.tracks[0]!.isVisible = true
  mocks.effects.length = 0
  mocks.getImageData.mockReturnValue({ data: new Uint8ClampedArray([0, 0, 0, 255]) })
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
  mocks.prepareCapture.mockResolvedValue(undefined)
  mocks.createCapture.mockReturnValue({
    initialize: mocks.prepareCapture,
    renderToCanvas: mocks.render,
    dispose: mocks.dispose,
  })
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
        moveTo: mocks.moveTo,
        getImageData: mocks.getImageData,
        arc: mocks.arc,
        closePath: mocks.closePath,
        lineTo: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        stroke: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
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

function committed() {
  return vi
    .spyOn(AgentSessionStore.prototype, 'readImage')
    .mockImplementation(async (_session, id, options) => {
      expect(options).toEqual({ requireToolReference: true })
      const image = staged[Number(id.split('_')[1]) - 1]
      return image ? ({ ...image, recordKind: 'tool_image' } as never) : undefined
    })
}
it('extracts the same source pixels after panning and repeated marks, independently of the parent crop', async () => {
  committed()
  const media = {
    id: 'photo',
    family: 'media',
    mediaType: 'image',
    mediaStatus: 'ready',
    runtime: { bunny: { imageClip: bitmap } },
  }
  mocks.getMediaItem.mockReturnValue(media)
  const initial = await executeViewMedia({ source: { kind: 'asset', path: '/photo' } }, context)
  expect(initial).toMatchObject({
    success: true,
    output: '',
    attachIds: [{ type: 'image', image: { id: 'observed_1' } }],
  })
  expect(staged[0]).toMatchObject({
    width: 2048,
    height: 1026,
    observation: { box: [0, 0, 4000, 2000] },
  })
  const box = [2400, 850, 2600, 950]
  const point = [2505, 897]
  await viewZoomTool.execute({ imageId: 'observed_1', box: [2320, 820, 2500, 920] }, context)
  await markPointTool.execute({ imageId: 'observed_2', box, point: [2500, 900] }, context)
  await markPointTool.execute({ imageId: 'observed_3', box, point }, context)
  await markPointTool.execute({ imageId: 'observed_1', box, point }, context)
  expect(staged[3]).toMatchObject({ observation: { box, point } })
  expect(staged[4]?.observation).toEqual(staged[3]?.observation)
  expect(staged[3]!.description).not.toMatch(/canvasPosition|shaderUV|imageId=/)
  expect(staged[2]?.observation).toMatchObject({ point: [2500, 900] })
  expect(mocks.draw.mock.calls.slice(-2)).toEqual(
    Array(2).fill([bitmap, 2400, 850, 200, 100, 64, 34, 1000, 500]),
  )
  expect(mocks.moveTo).toHaveBeenCalledWith(64 + 105 * 5 - 5, 34 + 47 * 5)
  await viewZoomTool.execute({ imageId: 'observed_4', box: [0, 0, 4000, 2000] }, context)
  expect(staged[5]?.observation).toMatchObject({ point })
  await viewZoomTool.execute({ imageId: 'observed_6', box: [0, 0, 2505, 897] }, context)
  expect(staged[6]?.observation).not.toHaveProperty('point')
  expect(mocks.bitmapClose).not.toHaveBeenCalled()
  media.runtime.bunny.imageClip = { ...bitmap }
  expect((await viewZoomTool.execute({ imageId: 'observed_1', box }, context)).output).toContain(
    'observation_stale',
  )
})
it('keeps exact marker styles on zoom, drops them outside the box and replaces them on a new mark', async () => {
  committed()
  await executeViewTimeline({ at: '00:00:00+00' }, context)
  const box = [0, 0, 200, 100]
  const point = [100, 50]
  const style = { shape: 'circle', color: 'cyan' }
  await markPointTool.execute({ imageId: 'observed_1', box, point, ...style }, context)
  expect(mocks.arc).toHaveBeenCalledWith(564, 284, 16, 0, 2 * Math.PI)
  expect(staged[1]?.description).toContain('point=[100,50]  shape=circle  color=cyan')
  await viewZoomTool.execute({ imageId: 'observed_2', box: [90, 40, 110, 60] }, context)
  expect(staged[2]?.observation).toMatchObject({ point, ...style })
  expect(mocks.getImageData).not.toHaveBeenCalled()
  await markPointTool.execute(
    { imageId: 'observed_3', box, point, shape: 'diamond', color: 'blue' },
    context,
  )
  expect(mocks.closePath).toHaveBeenCalledOnce()
  expect(staged[3]?.description).toContain('shape=diamond  color=blue')
  await viewZoomTool.execute({ imageId: 'observed_4', box: [0, 0, 100, 50] }, context)
  expect(staged[4]?.description).not.toMatch(/point=|shape=|color=/)
  expect(staged[1]?.observation).toMatchObject(style)
  await markPointTool.execute({ imageId: 'observed_4', box, point }, context)
  expect(staged[5]?.observation).toMatchObject({ point, shape: 'crosshair', color: 'white' })
})

it.each([
  [[255, 255, 255, 255], 'black'],
  [[255, 0, 0, 255], 'cyan'],
  [[0, 255, 0, 255, 255, 0, 255, 0], 'magenta'],
  [[0, 0, 255, 255], 'yellow'],
  [[255, 255, 255, 0], 'white'],
] as const)(
  'auto picks a contrasting color near the clipped point on %j',
  async (pixels, color) => {
    committed()
    await executeViewTimeline({ at: '00:00:00+00' }, context)
    mocks.getImageData.mockReturnValueOnce({ data: new Uint8ClampedArray(pixels) })
    const point = [10, 20]
    const box = [10, 20, 30, 40]
    await markPointTool.execute(
      { imageId: 'observed_1', box, point, shape: 'corners', color: 'auto' },
      context,
    )
    expect(mocks.getImageData).toHaveBeenCalledWith(64, 34, 24, 24)
    expect(staged[1]?.description).toContain('shape=corners  color=' + color)
    await viewZoomTool.execute({ imageId: 'observed_2', box: [0, 0, 500, 500] }, context)
    expect(staged[2]?.observation).toMatchObject({ point, shape: 'corners', color })
    expect(mocks.getImageData).toHaveBeenCalledOnce()
  },
)

it('reads legacy white crosshairs and rejects invalid or unbound marker styles', async () => {
  committed()
  await executeViewTimeline({ at: '00:00:00+00' }, context)
  const observation = staged[0]!.observation!
  if (observation.kind !== 'single') throw new Error('expected single frame')
  expect(isVisualObservation({ ...observation, shape: 'circle', color: 'cyan' })).toBe(false)
  observation.point = [20, 20]
  for (const style of [
    { shape: 'circle' },
    { color: 'white' },
    { shape: 'circle', color: 'auto' },
    { shape: 'unknown', color: 'black' },
  ])
    expect(isVisualObservation({ ...observation, ...style })).toBe(false)
  await viewZoomTool.execute({ imageId: 'observed_1', box: [0, 0, 40, 40] }, context)
  expect(staged[1]?.description).toContain('shape=crosshair  color=white')
  expect(mocks.getImageData).not.toHaveBeenCalled()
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
  expect(staged[0]).toMatchObject({ width: 2048, height: 1026 })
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
  expect(result.output).toBe('')
  expect(staged[0]!.description).toContain('source=asset')
  expect(staged[0]!.description).toContain('requested=9  drawn=1')
  expect(staged[0]!.description).toContain('grid=1×1')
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
      draw: mocks.sampleDraw,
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
        draw: mocks.sampleDraw,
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
  // 截帧会话带着本次要渲染的帧，效果包预编译才能收窄到命中范围。
  expect(mocks.createCapture).toHaveBeenCalledWith(
    expect.objectContaining({ frameNumbers: [30, 59] }),
  )
  expect(mocks.render.mock.calls.map(([frame]) => frame)).toEqual([30, 59])
  expect(result.output).toBe('')
  expect(staged[0]!.description).toContain('source=timeline')
  expect(staged[0]!.description).toContain('range=[00:00:01+00,00:00:02+00)')
  expect(staged[0]!.description).toContain('grid=2×2')
  expect(mocks.dispose).toHaveBeenCalledOnce()
})

it('returns one composed frame for a timeline point observation', async () => {
  const result = await executeViewTimeline({ at: '00:00:00+00' }, context)
  expect(result.attachIds).toHaveLength(1)
  expect(mocks.render.mock.calls.map(([frame]) => frame)).toEqual([0])
  expect(staged[0]!.description).toContain('at=00:00:00+00')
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

it('requires exact sheet selection even after decoder deduplication and checks timestamps', async () => {
  committed()
  const media = video()
  mocks.getMediaItem.mockReturnValue(media)
  const source = { kind: 'asset', path: '/video' }
  await executeViewMedia(
    { source, timeRange: { start: '00:00:00+00', end: '00:00:00+02' } },
    context,
  )
  const args = { imageId: 'observed_1', box: [0, 0, 1920, 1080] }
  expect(staged[0]?.observation).toMatchObject({
    kind: 'sheet',
    requested: 9,
    frames: [{ frame: 0, timestamp: 2 }],
  })
  for (const result of [
    await viewZoomTool.execute(args, context),
    await viewZoomTool.execute({ ...args, at: '00:00:00+01' }, context),
    await markPointTool.execute({ ...args, point: [1, 1] }, context),
  ]) {
    expect(result.output).toContain('frame_selection_required')
    expect(result.output).toContain('00:00:00+00')
  }
  expect(staged).toHaveLength(1)
  const at = '00:00:00+00'
  expect((await viewZoomTool.execute({ ...args, at }, context)).success).toBe(true)
  expect(staged[1]?.observation).toMatchObject({
    kind: 'single',
    frame: { frame: 0, timestamp: 2 },
  })
  media.runtime.bunny.bunnyMedia.getVideoDisplayRange.mockResolvedValue({ start: 3, end: 13 })
  expect((await viewZoomTool.execute({ ...args, at }, context)).output).toContain(
    'observation_stale',
  )
})

it('uses the full odd portrait dimensions and rejects invalid boxes instead of clipping', async () => {
  committed()
  const rotated = { ...bitmap, width: 51, height: 101 }
  mocks.getMediaItem.mockReturnValue({
    id: 'rotated',
    family: 'media',
    mediaType: 'image',
    mediaStatus: 'ready',
    runtime: { bunny: { imageClip: rotated } },
  })
  await executeViewMedia({ source: { kind: 'asset', path: '/rotated' } }, context)
  const imageId = 'observed_1'
  const box = [50, 100, 51, 101]
  for (const bad of [
    [-1, 0, 1, 1],
    [0, 0, 52, 101],
    [0, 0, 51, 102],
    [0, 0, 0, 1],
    [2, 1, 1, 2],
    [1, 1.5, 3, 4],
    [0, 1, 2, 1],
  ]) {
    expect((await viewZoomTool.execute({ imageId, box: bad }, context)).output).toContain(
      'invalid_arguments',
    )
  }
  for (const point of [
    [51, 100],
    [50, 101],
    [49, 100],
    [50, 99],
    [50, 100.1],
  ]) {
    expect((await markPointTool.execute({ imageId, box, point }, context)).output).toContain(
      'invalid_arguments',
    )
  }
  expect(
    (await viewZoomTool.execute({ imageId, box, at: '00:00:00+00' }, context)).output,
  ).toContain('invalid_arguments')
  expect(staged).toHaveLength(1)
  const last = await markPointTool.execute({ imageId, box, point: [50, 100] }, context)
  expect(last.success).toBe(true)
  expect(mocks.draw).toHaveBeenLastCalledWith(rotated, 50, 100, 1, 1, 64, 34, 16, 16)
  expect(staged[1]?.description).toContain('displayScale=16×')
  expect(staged[1]?.description).not.toContain('shaderUV')
})

it('uses the same geometry for ticks, crosshair and exact downstream coordinates', () => {
  expect(timelineCoordinates([2505, 897], { width: 4000, height: 2000 })).toEqual({
    canvasPosition: [505, 103],
    shaderUV: [0.62625, 0.5515],
  })
  expect(timelineCoordinates([50, 100], { width: 51, height: 101 })).toEqual({
    canvasPosition: [24.5, -49.5],
    shaderUV: [50 / 51, 1 - 100 / 101],
  })
  for (const box of [
    [0, 0, 4000, 2000],
    [27, 100, 28, 101],
    [13, 17, 101, 3019],
    [2400, 850, 2600, 950],
  ] as Box[]) {
    const { map, scale, left, top, width, height } = displayArea(box)
    expect(Math.max(left + width, top + height)).toBeLessThanOrEqual(2048)
    expect(map([box[0], box[1]])).toEqual([left, top])
    expect(map([box[2], box[3]])).toEqual([left + width, top + height])
    expect(rulerStep(45, scale) * scale).toBeGreaterThanOrEqual(45)
    expect(String(rulerStep(45, scale))).toMatch(/^[125]0*$/)
  }
})

it('refuses uncommitted, foreign, legacy and malformed image records', async () => {
  const read = vi.spyOn(AgentSessionStore.prototype, 'readImage')
  for (const [record, code] of [
    [undefined, 'observation_not_found'],
    [{ recordKind: 'user_attachment' }, 'observation_not_found'],
    [{ recordKind: 'tool_image' }, 'observation_stale'],
    [{ recordKind: 'tool_image', observation: { kind: 'single' } }, 'observation_stale'],
  ] as const) {
    read.mockResolvedValueOnce(record as never)
    expect(
      (await viewZoomTool.execute({ imageId: 'old', box: [0, 0, 1, 1] }, context)).output,
    ).toContain(code)
  }
  expect(mocks.createCapture).not.toHaveBeenCalled()
  expect(staged).toEqual([])
})

it('rejects changed tracks across calls and after rendering but before staging', async () => {
  committed()
  const at = '00:00:00+00'
  await executeViewTimeline({ at }, context)
  const args = { imageId: 'observed_1', point: [0, 0], box: [0, 0, 1920, 1080] }
  await markPointTool.execute(args, context)
  expect(staged[1]?.description).toContain('canvasPosition=[-960,540]  shaderUV=[0,1]')
  mocks.tracks[0]!.isVisible = false
  expect((await markPointTool.execute(args, context)).output).toContain('observation_stale')
  expect(mocks.createCapture).toHaveBeenCalledTimes(2)
  mocks.tracks[0]!.isVisible = true
  mocks.dispose.mockImplementationOnce(() => {
    mocks.tracks[0]!.isVisible = false
  })
  expect((await markPointTool.execute(args, context)).output).toContain('observation_stale')
  expect(staged).toHaveLength(2)
})

function observeEffect() {
  committed()
  const runtime: { recompileId?: string } = {}
  mocks.effects.push({ effectDirectoryId: 'dir_effect', runtime })
  return runtime
}

it.each([viewZoomTool, markPointTool])(
  'expires original and derived $name images on explicit recompile and allows fresh images',
  async (tool) => {
    const runtime = observeEffect()
    const observe = () => executeViewTimeline({ at: '00:00:00+00' }, context)
    const run = (imageId: string) =>
      tool.execute(
        {
          imageId,
          box: [0, 0, 100, 100],
          ...(tool.name === 'mark_point' && { point: [10, 10] }),
        },
        context,
      )
    await observe()
    expect((await run('observed_1')).success).toBe(true)
    runtime.recompileId = 'rebuild'
    for (const imageId of ['observed_1', 'observed_2']) {
      const result = await run(imageId)
      expect(result.success).toBe(false)
      expect(JSON.parse(result.output)).toMatchObject({ code: 'observation_stale' })
      expect(result.error).toContain(`imageId=${imageId} 已过期，时间轴引用的效果包已重新编译`)
      expect(result.error).toContain('view_timeline')
      expect(result.attachIds).toBeUndefined()
    }
    expect(mocks.createCapture).toHaveBeenCalledTimes(2)
    await observe()
    expect((await run('observed_3')).success).toBe(true)
    runtime.recompileId = 'second-rebuild'
    expect((await run('observed_4')).error).toMatch(/imageId=observed_4 已过期.*效果包已重新编译/)
    expect(staged).toHaveLength(4)
  },
)

it.each([viewZoomTool, markPointTool])(
  'rejects the old image when $name triggers a rebuild after saving',
  async (tool) => {
    const runtime = observeEffect()
    const at = '00:00:00+00'
    await executeViewTimeline({ at }, context)
    mocks.prepareCapture.mockImplementationOnce(async () => {
      runtime.recompileId = 'after-save'
    })
    const result = await tool.execute(
      {
        imageId: 'observed_1',
        box: [0, 0, 20, 20],
        ...(tool.name === 'mark_point' && { point: [10, 10] }),
      },
      context,
    )
    expect(result.error).toMatch(/imageId=observed_1 已过期.*效果包已重新编译.*view_timeline/)
    expect(mocks.render).toHaveBeenCalledOnce()
    expect(mocks.dispose).toHaveBeenCalledTimes(2)
    expect(staged).toHaveLength(1)
    mocks.prepareCapture.mockImplementationOnce(async () => {
      runtime.recompileId = 'next-save'
    })
    expect((await executeViewTimeline({ at }, context)).success).toBe(true)
    expect(staged[1]?.observation?.source).toMatchObject({ recompileVersion: 'next-save' })
  },
)

it('reports stale IDs even on failed rebuilds, and surfaces the compiler error for a fresh view', async () => {
  const runtime = observeEffect()
  const at = '00:00:00+00'
  await executeViewTimeline({ at }, context)
  mocks.prepareCapture.mockImplementationOnce(async () => {
    runtime.recompileId = 'failed'
    throw new Error('Shader 编译失败')
  })
  const result = await viewZoomTool.execute({ imageId: 'observed_1', box: [0, 0, 20, 20] }, context)
  expect(result.error).toMatch(/imageId=observed_1 已过期.*效果包已重新编译/)
  mocks.prepareCapture.mockRejectedValueOnce(new Error('Shader 编译失败'))
  expect((await executeViewTimeline({ at }, context)).error).toContain('Shader 编译失败')
  expect(staged).toHaveLength(1)
})

it('rejects an effect recompile during capture before staging a result', async () => {
  const runtime = observeEffect()
  await executeViewTimeline({ at: '00:00:00+00' }, context)
  mocks.dispose.mockImplementationOnce(() => {
    runtime.recompileId = 'rebuilt'
  })
  const result = await viewZoomTool.execute({ imageId: 'observed_1', box: [0, 0, 20, 20] }, context)
  expect(result.error).toMatch(/imageId=observed_1 已过期.*效果包已重新编译/)
  expect(staged).toHaveLength(1)
})

it('rejects a changed user attachment even if the same ID, dimensions and file name are reused', async () => {
  const attachment = { ...agentImageFixture('a', 'user', 'project'), recordKind: 'user_attachment' }
  vi.spyOn(AgentSessionStore.prototype, 'readImage').mockImplementation(
    async (_session, id) =>
      (id === 'a' ? attachment : { recordKind: 'tool_image', ...staged[0] }) as never,
  )
  mocks.readAttachment.mockResolvedValue(new Blob(['before']))
  await executeViewMedia({ source: { kind: 'attachment', attachmentId: 'a' } }, context)
  mocks.readAttachment.mockResolvedValue(new Blob(['after!']))
  expect(
    (await viewZoomTool.execute({ imageId: 'observed_1', box: [0, 0, 1, 1] }, context)).output,
  ).toContain('observation_stale')
  expect(staged).toHaveLength(1)
})

it('versions animation and effect parameters, ignoring package file edits, playhead and selection', async () => {
  const { timelineVersion } = await import('@/core/agent/tools/viewVersion')
  const asset = { id: 'photo', mediaType: 'image', runtime: { bunny: { imageClip: bitmap } } }
  const clip = {
    id: 'clip',
    mediaItemId: 'photo',
    trackId: 'v',
    mediaType: 'image',
    runtime: { renderConfig: { x: 0 } },
    timeRange: { timelineStartTime: 0, timelineEndTime: 30 },
    baseRenderConfig: { visual: { x: 10 } },
    animation: { groups: [{ keyframes: [{ value: 15 }] }] },
    motionFollow: {
      enabled: true,
      positionSmoothing: 60,
      sizeSmoothing: 70,
      followSize: true,
      sizeReferenceFrame: 0,
    },
  }
  const effect = {
    id: 'fx',
    runtime: {},
    effectDirectoryId: 'directory',
    trackId: 't',
    effectParams: { amount: 1 },
  }
  const file = { id: 'font', name: 'sample.ttf', content: { contentSha256: 'initial' } }
  const store = {
    projectId: 'p',
    videoResolution: { width: 1920, height: 1080 },
    tracks: [
      { id: 'v', isVisible: true },
      { id: 't', isVisible: true },
    ],
    timelineItems: [clip],
    customEffectItems: [effect],
    getMediaItem: () => asset,
    getDirectory: () => ({ id: 'directory' }),
    getDirectoryContent: vi.fn(() => [{ id: 'font', type: 'asset' }]),
    getAsset: () => file,
    currentFrame: 0,
    selectedClipTimelineItemId: '',
  }
  const version = () => timelineVersion(store as never)
  let previous = version()
  store.currentFrame = 10
  store.selectedClipTimelineItemId = 'clip'
  clip.runtime.renderConfig.x = 4
  file.content.contentSha256 = 'replaced'
  expect(version()).toEqual(previous)
  expect(store.getDirectoryContent).not.toHaveBeenCalled()
  for (const change of [
    () => store.videoResolution.width++,
    () => store.tracks.reverse(),
    () => clip.timeRange.timelineStartTime++,
    () => clip.baseRenderConfig.visual.x++,
    () => clip.animation.groups[0]!.keyframes[0]!.value++,
    () => clip.motionFollow.positionSmoothing++,
    () => clip.motionFollow.sizeSmoothing++,
    () => clip.motionFollow.sizeReferenceFrame++,
    () => {
      clip.motionFollow.followSize = false
    },
    () => {
      asset.runtime.bunny.imageClip = { ...bitmap }
    },
    () => effect.effectParams.amount++,
    () => {
      store.tracks[0]!.isVisible = false
    },
  ]) {
    change()
    const current = version()
    expect(current).not.toEqual(previous)
    previous = current
  }
})

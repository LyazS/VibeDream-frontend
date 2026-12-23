import { describe, expect, it, vi } from 'vitest'
import { PathResolver } from '@/core/filesystem/core/PathResolver'
import {
  objectRange,
  objectPasses,
  portraitPasses,
  processedRanges,
  reverseBatches,
} from '@/core/segmentation/direction'
import { readLumaPlane, readMaskPlane } from '@/core/segmentation/frames'
import {
  anchorLogits,
  applyCorrection,
  foregroundPoint,
  splitAnchor,
} from '@/core/segmentation/correction'
import { validateSubjectMasks, type SubjectMask } from '@/core/segmentation/mask'
import { MediaBunnyTimelineClipRuntime } from '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'

const mask: SubjectMask = {
  id: 'm',
  name: 'M',
  type: 'object',
  startFrame: 60,
  endFrame: 120,
  dataHash: 'a'.repeat(64),
}
const box = { frame: 60, kind: 'box', x0: 0, y0: 0, x1: 1, y1: 1 }
describe('subject mask corrections', () => {
  it('adds and subtracts only the proposed region, without changing the starting mask', () => {
    const alpha = Uint8Array.of(255, 0, 255, 0)
    const added = applyCorrection(Uint8Array.of(0, 0, 255, 255), { kind: 'add', alpha })
    expect([...added]).toEqual([255, 0, 255, 255])
    const reduced = applyCorrection(Uint8Array.of(0, 255, 255, 0), {
      kind: 'subtract',
      alpha: added,
    })
    expect([...reduced]).toEqual([255, 0, 0, 255])
    expect([...alpha]).toEqual([255, 0, 255, 0])
    expect(() => applyCorrection(Uint8Array.of(255), { kind: 'add', alpha })).toThrow()
  })

  it('keeps the original and a disjoint addition in separate memories for points and boxes', () => {
    const logits = anchorLogits(Uint8Array.of(255, 0, 0, 255), 4, 1, 4)
    const point = { x: 0.1, y: 0.5, label: 1 }
    const groups = splitAnchor(logits, 4, [point, point])
    expect(groups).toHaveLength(2)
    expect(
      splitAnchor(logits, 4, [
        { x: 0, y: 0, label: 2 },
        { x: 0.25, y: 1, label: 3 },
      ]),
    ).toEqual(groups)
    for (let i = 0; i < logits.length; i++) {
      expect(groups.filter((g) => g[i] > 0).length).toBe(logits[i] > 0 ? 1 : 0)
    }
    expect(foregroundPoint(groups[1], 4)?.x).toBe(0.875)
  })

  it('preserves a seed smaller than a memory cell without inventing one on an empty frame', () => {
    const alpha = new Uint8Array(64)
    expect(anchorLogits(alpha, 8, 8, 2).includes(1)).toBe(false)
    alpha[63] = 255
    expect([...anchorLogits(alpha, 8, 8, 2)]).toEqual([-1, -1, -1, 1])
  })

  it('derives foreground from pixels even if only an exclusion prompt was recorded', () => {
    const logits = anchorLogits(Uint8Array.of(0, 0, 255, 255, 0, 0, 255, 255), 4, 2, 2)
    expect([...logits]).toEqual([-1, 1, -1, 1])
    expect(splitAnchor(logits, 2, [{ x: 0.25, y: 0.25, label: 0 }])).toEqual([logits])
    expect(foregroundPoint(logits, 2)).toEqual({ x: 0.75, y: 0.25, label: 1 })
    expect(foregroundPoint(new Float32Array(4).fill(-1), 2)).toBeUndefined()
  })
})
describe('subject mask metadata', () => {
  it('checks path segments, hashes, spans, prompt coordinates and IDs', () => {
    const paths = new PathResolver()
    expect(paths.getSubjectMaskPath('p', 'a', mask.dataHash)).toBe(
      'projects/p/segmentation/a-' + mask.dataHash + '.webm',
    )
    for (const part of ['', '..', 'a/b', 'a\\b']) {
      expect(() => paths.getSubjectMaskPath(part, 'a', mask.dataHash)).toThrow()
      expect(() => paths.getSubjectMaskPath('p', part, mask.dataHash)).toThrow()
      expect(() => paths.getSubjectMaskPath('p', 'a', part)).toThrow()
    }
    validateSubjectMasks(
      [{ ...mask, prompts: [box, { frame: 119, kind: 'keep', x: 0, y: 1 }] }],
      'video',
    )
    expect(() => validateSubjectMasks([mask, mask], 'video')).toThrow()
    expect(() => validateSubjectMasks([mask], 'image')).toThrow()
    for (const patch of [
      { startFrame: -1 },
      { endFrame: 60 },
      { type: 'future' },
      { dataHash: 'bad' },
      { prompts: [{ ...box, x1: 2 }] },
      { prompts: [{ ...box, frame: 120 }] },
      { prompts: [{ ...box, y0: 1 }] },
    ]) {
      expect(() => validateSubjectMasks([{ ...mask, ...patch }], 'video')).toThrow()
    }
  })
})

function fakeFrame(format: string, fullRange = false) {
  return {
    format,
    colorSpace: { fullRange },
    visibleRect: { x: 2, y: 2, width: 3, height: 2 },
    displayWidth: 3,
    displayHeight: 2,
    allocationSize: () => 16,
    copyTo: vi.fn(async (bytes: Uint8Array) => {
      bytes.set([0, 16, 235], 2)
      bytes.set([255, 42, 128], 7)
      return [{ offset: 2, stride: 5 }]
    }),
    close: vi.fn(),
  }
}
it.each(['I420', 'NV12'])(
  'extracts raw Y bytes using %s visible rectangle and stride',
  async (format) => {
    const frame = fakeFrame(format)
    const plane = await readMaskPlane(frame as unknown as VideoFrame)
    expect([...plane.alpha]).toEqual([0, 16, 235, 255, 42, 128])
    expect(frame.copyTo).toHaveBeenCalledWith(expect.any(Uint8Array), { rect: frame.visibleRect })
    const fullRange = fakeFrame(format, true) as unknown as VideoFrame
    expect(await readLumaPlane(fullRange)).toEqual(plane)
    await expect(readMaskPlane(fullRange)).rejects.toThrow('色彩范围')
  },
)

function createMaskRuntime(timestamp: number, frame = fakeFrame('I420'), gray8 = false) {
  const sample = {
    timestamp,
    clone: () => ({ ...sample }),
    toVideoFrame: () => frame,
    close: vi.fn(),
  }
  const read = vi.fn(async (_time: number) => sample)
  const media = {
    ready: Promise.resolve(),
    durationN: 3n,
    isWriterVideo: gray8,
    gray8,
    clockwiseRotation: 0,
    videoSamplesAtTimestamps: () =>
      async function* (timestamps: Iterable<number>) {
        for (const time of timestamps) yield await read(time)
      },
    videoGetSample: () => read,
    audioBuffersFunc: () => null,
  }
  const runtime = new MediaBunnyTimelineClipRuntime(
    'video',
    media as unknown as BunnyMedia,
    {
      timelineStartTime: 0,
      timelineEndTime: 3,
      clipStartTime: 0,
      clipEndTime: 3,
    },
    !gray8,
  )
  return { runtime, sample, read }
}

it('samples a stretched Gray8 clip at the source frame midpoint without binding a subject mask', async () => {
  const { runtime, read } = createMaskRuntime(0.067, fakeFrame('I420'), true)
  runtime.setTimeRange({
    timelineStartTime: 0,
    timelineEndTime: 6,
    clipStartTime: 0,
    clipEndTime: 3,
  })
  const frame = await runtime.waitVisualFrame(5)
  expect(frame?.maskPlane).toBeUndefined()
  expect(frame?.grayPlane?.alpha).toEqual(Uint8Array.of(0, 16, 235, 255, 42, 128))
  expect(read).toHaveBeenCalledWith(2.5 / 30)
  await runtime.dispose()
})

it('rejects stale samples for exact and batch reads, even if the requested frame exists', async () => {
  const { runtime, sample, read } = createMaskRuntime(0.033)
  await expect(runtime.waitVisualFrame(2)).rejects.toThrow('时间戳')
  await expect(runtime.iterateVisualFrames([2]).next()).rejects.toThrow('时间戳')
  expect(read.mock.calls).toEqual([[2.5 / 30], [2.5 / 30]])
  expect(sample.close).toHaveBeenCalledTimes(2)
  await runtime.dispose()
})

it('drops an aborted frame while copying Y without populating the exact cache', async () => {
  const frame = fakeFrame('NV12')
  const controller = new AbortController()
  frame.copyTo.mockImplementationOnce(async () => {
    controller.abort()
    return [{ offset: 0, stride: 3 }]
  })
  const { runtime, sample, read } = createMaskRuntime(0.067, frame)
  await expect(runtime.waitVisualFrame(2, { signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(sample.close).toHaveBeenCalledOnce()
  expect(frame.close).toHaveBeenCalledOnce()
  expect((await runtime.waitVisualFrame(2))?.maskPlane?.width).toBe(3)
  expect(read).toHaveBeenCalledTimes(2)
  await runtime.dispose()
})

import { maskIndex, normalizeBinding } from '@/core/segmentation/binding'
import { MaskedClipRuntime } from '@/core/segmentation/runtime'
import { openReader } from '@/core/segmentation/openReader'
vi.mock('@/core/segmentation/openReader', () => ({ openReader: vi.fn() }))

it('normalizes optional settings and maps stretched, trimmed and still coverage', () => {
  const binding = { maskId: 'm', enabled: true }
  expect(normalizeBinding({ ...binding, invert: false, featherPx: 0, expandPx: 0 })).toEqual(
    binding,
  )
  for (const invalid of [
    { maskId: '../x' },
    { featherPx: -1 },
    { expandPx: 65 },
    { expandPx: 0.25 },
  ])
    expect(() => normalizeBinding({ ...binding, ...invalid })).toThrow()
  const range = { timelineStartTime: 3, timelineEndTime: 131, clipStartTime: 58, clipEndTime: 122 }
  expect([6, 7, 8, 9, 126, 127].map((i) => maskIndex(range, false, i, mask))).toEqual([
    null,
    0,
    0,
    1,
    59,
    null,
  ])
  expect(maskIndex(range, true, 130, { ...mask, startFrame: 0, endFrame: 1 })).toBe(0)
})

describe('object mask directions', () => {
  it('uses the preceding confirmation or the first one for an earlier playhead', () => {
    const frames = [60, 120, 150]
    expect(objectRange([], 100, 40, 200)).toBeUndefined()
    expect(objectRange(frames, 39, 40, 200)).toBeUndefined()
    expect(objectRange(frames, 40, 40, 200)).toEqual({ start: 40, anchor: 60, end: 120 })
    expect(objectRange(frames, 119, 40, 200)).toEqual({ start: 40, anchor: 60, end: 120 })
    expect(objectRange(frames, 120, 40, 200)).toEqual({ start: 61, anchor: 120, end: 150 })
    expect(objectRange(frames, 199, 40, 200)).toEqual({ start: 121, anchor: 150, end: 200 })
  })
  it('resets from the same prompt, excluding all three confirmed frames', () => {
    const range = objectRange([4, 9, 15], 9, 4, 20)!
    const forward = { start: 10, end: 15, anchor: 9, reverse: false }
    const backward = { start: 5, end: 9, anchor: 9, reverse: true }
    expect(objectPasses('both', range)).toEqual([forward, backward])
    expect(processedRanges([forward, backward], 0)).toEqual([])
    expect(processedRanges([forward, backward], 6)).toEqual([
      { start: 10, end: 15 },
      { start: 8, end: 9 },
    ])
    expect(processedRanges([forward, backward], 9)).toEqual([
      { start: 10, end: 15 },
      { start: 5, end: 9 },
    ])
    expect(objectPasses('forward', range)).toEqual([forward])
    expect(objectPasses('backward', range)).toEqual([backward])
    expect(objectPasses('both', objectRange([4, 5, 6], 5, 4, 20)!)).toEqual([])
    expect(objectPasses('both', objectRange([9], 9, 5, 10)!)).toEqual([backward])
    expect(objectPasses('both', objectRange([9], 9, 9, 15)!)).toEqual([forward])
  })
})

it('keeps a complete pair while seeking, rejects late data on version changes and supports abort during open', async () => {
  const timeRange = {
    timelineStartTime: 0,
    timelineEndTime: 62,
    clipStartTime: 60,
    clipEndTime: 122,
  }
  const source = {
    timeRange,
    mediaType: 'video',
    peekVisualFrame: (frameNumber: number) => ({ frameNumber, timeRange }),
    dispose: vi.fn(),
  }
  const item = { subjectMask: { maskId: 'm', enabled: true }, runtime: {} }
  const asset = { metadata: { subjectMasks: [mask] } }
  const clip = new MaskedClipRuntime(source as never, item as never, asset as never)
  let index = 0
  const dispose = vi.fn()
  const reader = {
    runtime: {
      prepare: vi.fn(),
      peekVisualFrame: () => ({ frameNumber: index, maskPlane: { alpha: Uint8Array.of(index) } }),
    },
    dispose,
  }
  vi.mocked(openReader).mockResolvedValueOnce(reader as never)
  expect(clip.peekVisualFrame(0)).toBeNull()
  await vi.waitFor(() => expect(clip.peekVisualFrame(0)?.maskPlane?.alpha[0]).toBe(0))
  for (const t of [5, 46, 23]) expect(clip.peekVisualFrame(t)?.frameNumber).toBe(0)
  index = 46
  expect(clip.peekVisualFrame(23)?.frameNumber).toBe(0)
  index = 23
  expect(clip.peekVisualFrame(23)?.maskPlane?.alpha[0]).toBe(23)
  expect(clip.peekVisualFrame(60)?.maskPlane).toBeUndefined()
  asset.metadata.subjectMasks = [{ ...mask, dataHash: 'b'.repeat(64) }]
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof openReader>>>()
  vi.mocked(openReader).mockReturnValueOnce(pending.promise)
  const abort = new AbortController()
  expect(clip.peekVisualFrame(23)).toBeNull()
  expect(dispose).toHaveBeenCalledOnce()
  const waiting = clip.waitVisualFrame(23, { signal: abort.signal })
  await vi.waitFor(() => expect(openReader).toHaveBeenCalledTimes(2))
  abort.abort()
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  item.subjectMask.enabled = false
  expect(clip.peekVisualFrame(23)?.maskPlane).toBeUndefined()
  pending.resolve(reader as never)
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2))
  await clip.dispose()
})

describe('portrait mask directions', () => {
  it('resets at the playhead on both passes but writes the start frame once', () => {
    const forward = { start: 6, end: 10, anchor: 6, reverse: false }
    const backward = { start: 4, end: 7, anchor: 6, reverse: true }
    expect(portraitPasses('forward', 4, 10, 6)).toEqual([forward])
    expect(portraitPasses('backward', 4, 10, 6)).toEqual([backward])
    expect(portraitPasses('both', 4, 10, 6)).toEqual([forward, { ...backward, end: 6 }])
    expect(portraitPasses('both', 4, 10, 4)).toEqual([{ ...forward, start: 4, anchor: 4 }])
    expect(portraitPasses('both', 4, 10, 9)).toEqual([{ ...backward, end: 10, anchor: 9 }])
    expect(portraitPasses('both', 4, 5, 4)).toEqual([{ ...forward, start: 4, end: 5, anchor: 4 }])
    expect(portraitPasses('both', 4, 10, 10)).toEqual([])
  })

  it('releases borrowed and queued reverse frames on stop or read failure', async () => {
    const signal = new AbortController().signal
    const released: number[] = []
    async function* read() {
      yield 1
      yield 2
      yield 3
    }
    const frames = (n: number) => reverseBatches(1, n + 1, 1, read, signal, (i) => released.push(i))
    for await (const i of frames(3)) {
      expect(i).toBe(3)
      expect(released).toEqual([])
      break
    }
    expect(released.sort()).toEqual([1, 2, 3])
    released.length = 0
    await expect(frames(4).next()).rejects.toThrow('倒序读取缺帧')
    expect(released.sort()).toEqual([1, 2, 3])
  })

  it('decodes ascending blocks and yields reverse frames without crossing the trim', async () => {
    const decoded: number[][] = []
    async function* read(start: number, end: number) {
      decoded.push([start, end])
      for (let i = start; i < end; i++) yield i
    }
    const abort = new AbortController()
    const frames = []
    for await (const frame of reverseBatches(5, 12, 16 * 1024 * 1024, read, abort.signal))
      frames.push(frame)
    expect(decoded).toEqual([
      [9, 12],
      [6, 9],
      [5, 6],
    ])
    expect(frames).toEqual([11, 10, 9, 8, 7, 6, 5])
    const pending = reverseBatches(5, 12, 1, read, abort.signal)
    await pending.next()
    abort.abort()
    await expect(pending.next()).rejects.toMatchObject({ name: 'AbortError' })
  })
})

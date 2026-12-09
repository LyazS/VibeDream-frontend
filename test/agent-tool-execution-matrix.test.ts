import { cloneDeep } from 'lodash'
import { describe, expect, it, vi } from 'vitest'
import { executeInsertAsset } from '@/core/agent/tools/insertAsset'
import { executeMoveClip } from '@/core/agent/tools/moveClip'
import { executeSplitClip } from '@/core/agent/tools/splitClip'
import { executeRemoveItem } from '@/core/agent/tools/removeItem'
import { executeListTracks } from '@/core/agent/tools/listTracks'
import { executeReadTracks } from '@/core/agent/tools/readTracks'
import { executeTrimClip } from '@/core/agent/tools/trimClip'
import type { ToolExecutionContext, ToolResult } from '@/core/agent/tools/types'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import { framesToTimecode } from '@/core/utils/timeUtils'
import { createLibraryFixture, type LibraryFixture } from './helpers/library-fixture'

const hoisted = vi.hoisted(() => ({ store: null as LibraryFixture | null }))
vi.mock('@/core/unifiedStore', () => ({
  useUnifiedStore: () => {
    const fixture = hoisted.store
    return fixture && { ...fixture, tracks: [...fixture.tracks.values()] }
  },
}))
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))
vi.mock('@/core/asset/storage', () => ({ assetStorageService: {} }))
vi.mock('@/core/custom-effects/packageRepository', () => ({
  customEffectPackageRepository: { readPackage: vi.fn() },
}))

const SOURCE_DURATION = 74
const INSERT_AT = 90
const VIDEO = { mediaType: 'video', trackType: 'video', name: 'source.mp4' } as const
const AUDIO = { mediaType: 'audio', trackType: 'audio', name: 'source.mp3' } as const
const IMAGE = { mediaType: 'image', trackType: 'video', name: 'source.png' } as const

type MediaCase = typeof VIDEO | typeof AUDIO | typeof IMAGE

function setupEditor({ mediaType, trackType, name }: MediaCase) {
  const fixture = createLibraryFixture()
  const media = fixture.addMediaAsset(name, fixture.root.id, mediaType, {
    duration: SOURCE_DURATION,
  })
  const track = fixture.addTrack({ id: 'track', name: 'Track', type: trackType })
  // The in-memory batch executes the real command, and media starts ready.
  const executeBatch = vi.spyOn(fixture, 'executeBatchCommand')
  hoisted.store = fixture
  return { fixture, media, track, executeBatch, path: `/${name}` }
}

function context(): ToolExecutionContext {
  return {
    toolCallId: 'call',
    userId: 'user',
    projectId: 'project',
    sessionId: 'session',
    modelCallId: 'model',
    signal: new AbortController().signal,
    isCurrent: () => true,
  }
}

function editorState(fixture: LibraryFixture) {
  return {
    assets: fixture.assets,
    directories: [...fixture.directories.values()],
    tracks: [...fixture.tracks.values()],
    timelineItems: fixture.timelineItems,
    customEffectItems: fixture.customEffectItems,
    history: fixture.history,
  }
}

function expectError(result: ToolResult, tool: string, code: string) {
  expect(result.success, result.output).toBe(false)
  expect(JSON.parse(result.output)).toMatchObject({ tool, code })
}

function timeRange(
  timelineStartTime: number,
  timelineEndTime: number,
  clipStartTime: number,
  clipEndTime: number,
): UnifiedTimeRange {
  return { timelineStartTime, timelineEndTime, clipStartTime, clipEndTime }
}

const SOURCE_CHOICES = {
  omitted: undefined,
  zero: 0,
  inner: 35,
  lastFrame: SOURCE_DURATION - 1,
  duration: SOURCE_DURATION,
  pastDuration: SOURCE_DURATION + 1,
} as const

type SourceChoice = keyof typeof SOURCE_CHOICES

const SOURCE_BOUNDARIES = Object.keys(SOURCE_CHOICES) as SourceChoice[]

// Allowed end choices for each start in the half-open source interval.
const ALLOWED_ENDS: Record<SourceChoice, readonly SourceChoice[]> = {
  omitted: ['omitted', 'inner', 'lastFrame', 'duration'],
  zero: ['omitted', 'inner', 'lastFrame', 'duration'],
  inner: ['omitted', 'lastFrame', 'duration'],
  lastFrame: ['omitted', 'duration'],
  duration: [],
  pastDuration: [],
}

const INSERT_CASES = [VIDEO, AUDIO, IMAGE].flatMap((media) =>
  SOURCE_BOUNDARIES.flatMap((startChoice) =>
    SOURCE_BOUNDARIES.map((endChoice) => ({ ...media, startChoice, endChoice })),
  ),
)

describe('executeInsertAsset source range matrix', () => {
  it.each(INSERT_CASES)(
    '$mediaType on $trackType with clipStart=$startChoice and clipEnd=$endChoice',
    async (testCase) => {
      const { fixture, media, track, executeBatch, path } = setupEditor(testCase)
      const existing = fixture.addTimelineItem({
        id: 'existing',
        mediaItemId: media.id,
        trackId: track.id,
        timeRange: timeRange(0, 1, 0, 1),
      })
      const before = cloneDeep(editorState(fixture))
      const clipStart = SOURCE_CHOICES[testCase.startChoice]
      const clipEnd = SOURCE_CHOICES[testCase.endChoice]
      const result = await executeInsertAsset(
        {
          path,
          trackId: track.id,
          start: framesToTimecode(INSERT_AT),
          ...(clipStart === undefined ? {} : { clipStart: framesToTimecode(clipStart) }),
          ...(clipEnd === undefined ? {} : { clipEnd: framesToTimecode(clipEnd) }),
        },
        context(),
      )

      if (!ALLOWED_ENDS[testCase.startChoice].includes(testCase.endChoice)) {
        expectError(result, 'insert_asset', 'invalid_source_range')
        expect(executeBatch).not.toHaveBeenCalled()
        expect(editorState(fixture)).toStrictEqual(before)
        return
      }

      const sourceStart = clipStart ?? 0
      const sourceEnd = clipEnd ?? SOURCE_DURATION
      const timelineEnd = INSERT_AT + sourceEnd - sourceStart
      expect(result.success, result.output).toBe(true)
      const payload = JSON.parse(result.output)
      expect(payload).toEqual({
        tool: 'insert_asset',
        clipId: expect.any(String),
        path,
        trackId: track.id,
        start: framesToTimecode(INSERT_AT),
        end: framesToTimecode(timelineEnd),
      })
      expect(executeBatch).toHaveBeenCalledOnce()
      expect(fixture.timelineItems).toHaveLength(2)
      expect(fixture.getTimelineItem(existing.id)).toStrictEqual(before.timelineItems[0])
      const inserted = fixture.getTimelineItem(payload.clipId)
      expect(inserted).toMatchObject({
        mediaItemId: media.id,
        mediaType: testCase.mediaType,
        trackId: track.id,
      })
      expect(inserted?.timeRange).toStrictEqual(
        timeRange(INSERT_AT, timelineEnd, sourceStart, sourceEnd),
      )
    },
  )
})

describe('Agent timeline tools with custom effect clips', () => {
  async function setupEffectClips() {
    const { fixture, media, track } = setupEditor(VIDEO)
    const mediaClip = {
      id: 'media-clip',
      mediaItemId: media.id,
      mediaType: VIDEO.mediaType,
      trackId: track.id,
      timeRange: timeRange(0, 30, 0, 30),
    }
    fixture.addTimelineItem(mediaClip)
    const effectTrack = fixture.addTrack({ id: 'effects', name: 'Effects', type: 'effect' })
    const emptyTrack = fixture.addTrack({ id: 'empty', name: 'Empty', type: 'effect' })
    fixture.addDirectory('Glow', fixture.root.id, 'custom-effect')
    const clipIds: string[] = []
    for (const start of [60, 30]) {
      const result = await executeInsertAsset(
        {
          path: '/Glow',
          trackId: effectTrack.id,
          start: framesToTimecode(start),
          duration: framesToTimecode(30),
        },
        context(),
      )
      expect(result.success, result.output).toBe(true)
      clipIds.push(JSON.parse(result.output).clipId)
    }
    return { fixture, track, mediaClip, effectTrack, emptyTrack, clipIds }
  }

  it('counts each effect placement on its own track alongside media clips', async () => {
    const { track, effectTrack, emptyTrack } = await setupEffectClips()

    const result = await executeListTracks({})

    expect(result.success, result.output).toBe(true)
    expect(JSON.parse(result.output)).toMatchObject({
      total: 3,
      tracks: [
        { trackId: track.id, type: 'video', clipCount: 1 },
        { trackId: effectTrack.id, type: 'effect', clipCount: 2 },
        { trackId: emptyTrack.id, type: 'effect', clipCount: 0 },
      ],
    })
  })

  it('reads effect clips in time order and filters them by overlap', async () => {
    const {
      track,
      mediaClip,
      effectTrack,
      emptyTrack,
      clipIds: [laterId, earlierId],
    } = await setupEffectClips()

    const result = await executeReadTracks({ trackIds: [track.id, effectTrack.id, emptyTrack.id] })

    expect(result.success, result.output).toBe(true)
    const earlier = {
      itemId: earlierId,
      itemType: 'custom-effect',
      start: framesToTimecode(30),
      end: framesToTimecode(60),
    }
    const later = {
      itemId: laterId,
      itemType: 'custom-effect',
      start: framesToTimecode(60),
      end: framesToTimecode(90),
    }
    expect(JSON.parse(result.output).tracks).toEqual([
      {
        trackId: track.id,
        total: 1,
        items: [
          {
            itemId: mediaClip.id,
            itemType: 'clip',
            mediaId: mediaClip.mediaItemId,
            mediaType: 'video',
            start: framesToTimecode(0),
            end: framesToTimecode(30),
          },
        ],
      },
      { trackId: effectTrack.id, total: 2, items: [earlier, later] },
      { trackId: emptyTrack.id, total: 0, items: [] },
    ])

    const filtered = await executeReadTracks({
      trackIds: [effectTrack.id],
      start: framesToTimecode(60),
      end: framesToTimecode(75),
    })

    expect(filtered.success, filtered.output).toBe(true)
    expect(JSON.parse(filtered.output).tracks).toEqual([
      { trackId: effectTrack.id, total: 1, items: [later] },
    ])
  })
  it('removes media and custom effect clips together', async () => {
    const { fixture, mediaClip, clipIds } = await setupEffectClips()
    const removedIds = [mediaClip.id, clipIds[0]!, clipIds[0]!]

    const result = await executeRemoveItem({ itemIds: removedIds })

    expect(result.success, result.output).toBe(true)
    expect(JSON.parse(result.output)).toMatchObject({
      tool: 'remove_item',
      removedItemIds: [mediaClip.id, clipIds[0]],
    })
    expect(fixture.getTimelineItem(mediaClip.id)).toBeUndefined()
    expect(fixture.getCustomEffectItem(clipIds[0]!)).toBeUndefined()
    expect(fixture.getCustomEffectItem(clipIds[1]!)).toBeDefined()
  })
  it('moves, trims, and splits custom effect clips', async () => {
    const {
      fixture,
      effectTrack,
      clipIds: [effectId],
    } = await setupEffectClips()

    const moved = await executeMoveClip({
      clipId: effectId,
      start: { from: framesToTimecode(60), to: framesToTimecode(90) },
      trackId: { from: effectTrack.id, to: effectTrack.id },
    })
    expect(moved.success, moved.output).toBe(true)
    expect(fixture.getCustomEffectItem(effectId)?.timeRange).toMatchObject({
      timelineStartTime: 90,
      timelineEndTime: 120,
    })

    const trimmed = await executeTrimClip({
      clipId: effectId,
      side: 'end',
      newValue: framesToTimecode(105),
    })
    expect(trimmed.success, trimmed.output).toBe(true)
    expect(JSON.parse(trimmed.output)).toMatchObject({
      after: { start: framesToTimecode(90), end: framesToTimecode(105) },
    })

    const split = await executeSplitClip({
      clipId: effectId,
      splitTimes: [framesToTimecode(98)],
    })
    expect(split.success, split.output).toBe(true)
    expect(JSON.parse(split.output).newClips).toEqual([
      { clipId: effectId, start: framesToTimecode(90), end: framesToTimecode(98) },
      { clipId: expect.any(String), start: framesToTimecode(98), end: framesToTimecode(105) },
    ])
  })
})

const ORIGINAL_TRIM_RANGE = timeRange(120, 140, 12, 52)

// Absolute timeline targets and expected source frames at 2× speed.
// A null entry is outside the source bounds or crosses the opposite timeline edge.
const TRIM_TARGETS = [
  { frame: 0, start: null, end: null },
  { frame: 113, start: null, end: null },
  { frame: 114, start: 0, end: null },
  { frame: 115, start: 2, end: null },
  { frame: 119, start: 10, end: null },
  { frame: 120, start: 12, end: null },
  { frame: 121, start: 14, end: 14 },
  { frame: 130, start: 32, end: 32 },
  { frame: 139, start: 50, end: 50 },
  { frame: 140, start: null, end: 52 },
  { frame: 141, start: null, end: 54 },
  { frame: 150, start: null, end: 72 },
  { frame: 151, start: null, end: 74 },
  { frame: 152, start: null, end: null },
] as const

const TRIM_CASES = [VIDEO, AUDIO].flatMap((media) =>
  (['start', 'end'] as const).flatMap((side) =>
    TRIM_TARGETS.map((target) => ({ ...media, side, frame: target.frame, source: target[side] })),
  ),
)

function trimState(range: UnifiedTimeRange) {
  return {
    start: framesToTimecode(range.timelineStartTime),
    end: framesToTimecode(range.timelineEndTime),
    clipStart: framesToTimecode(range.clipStartTime),
    clipEnd: framesToTimecode(range.clipEndTime),
  }
}

describe('executeTrimClip boundary matrix', () => {
  it.each(TRIM_CASES)('$mediaType $side to absolute frame $frame', async (testCase) => {
    const { fixture, media, track, executeBatch } = setupEditor(testCase)
    const clip = {
      id: 'clip',
      mediaType: testCase.mediaType,
      mediaItemId: media.id,
      trackId: track.id,
      timeRange: { ...ORIGINAL_TRIM_RANGE },
    }
    fixture.addTimelineItem(clip)
    const before = cloneDeep(editorState(fixture))
    const { side, frame, source } = testCase
    const result = await executeTrimClip({
      clipId: clip.id,
      side,
      newValue: framesToTimecode(frame),
    })

    if (source === null) {
      expectError(result, 'trim_clip', 'invalid_range')
      expect(executeBatch).not.toHaveBeenCalled()
      expect(editorState(fixture)).toStrictEqual(before)
      return
    }

    const expectedRange =
      side === 'start'
        ? { ...ORIGINAL_TRIM_RANGE, timelineStartTime: frame, clipStartTime: source }
        : { ...ORIGINAL_TRIM_RANGE, timelineEndTime: frame, clipEndTime: source }
    expect(result.success, result.output).toBe(true)
    expect(JSON.parse(result.output)).toMatchObject({
      tool: 'trim_clip',
      clipId: clip.id,
      side,
      before: trimState(ORIGINAL_TRIM_RANGE),
      after: trimState(expectedRange),
    })
    expect(executeBatch).toHaveBeenCalledOnce()
    expect(fixture.timelineItems).toHaveLength(1)
    expect(fixture.getTimelineItem(clip.id)?.timeRange).toStrictEqual(expectedRange)
  })
})

/** insert_asset：按路径把媒体素材或效果包插入时间轴。 */

import { isMediaAsset } from '@/core/asset/types'
import { customEffectPackageRepository } from '@/core/custom-effects/packageRepository'
import { CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES } from '@/core/custom-effects/types'
import { isTimeRangeOverlapping } from '@/core/utils/timeOverlapUtils'
import { framesToTimecode } from '@/core/utils/timeUtils'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import { isCustomEffectDirectory, resolveLibraryEntry } from './libraryFileView'
import {
  buildTimelineItemFromMedia,
  createTimelineCommandHelpers,
  ensureMediaReadyForInsert,
  executeSingleCommand,
  parseRequiredTimecode,
} from './timelineEditShared'

function assertCurrent(context: ToolExecutionContext): void {
  context.signal.throwIfAborted()
  if (!context.isCurrent()) {
    throw new LibraryToolError('workspace_changed', '工具执行归属已失效。')
  }
}

function readRequiredString(args: Record<string, unknown>, field: string): string {
  const value = args[field]
  if (typeof value !== 'string' || !value.trim()) {
    throw new LibraryToolError('invalid_arguments', `${field} 必须是非空字符串。`)
  }
  return value
}

function parseTimecodeArg(
  tool: string,
  value: unknown,
  field: string,
): { frames: number; timecode: string } | null {
  if (value === undefined) return null
  const parsed = parseRequiredTimecode(tool, value, field)
  if (!parsed.ok)
    throw new LibraryToolError('invalid_arguments', parsed.error.error || '时间码不合法。')
  return { frames: parsed.frames, timecode: parsed.timecode }
}

function collectOverlappingMediaClipIds(trackId: string, start: number, end: number): string[] {
  return useUnifiedStore()
    .timelineItems.filter(
      (item) =>
        item.trackId === trackId &&
        isTimeRangeOverlapping(
          { start, end },
          { start: item.timeRange.timelineStartTime, end: item.timeRange.timelineEndTime },
        ),
    )
    .map((item) => item.id)
}

function collectOverlappingEffectClipIds(trackId: string, start: number, end: number): string[] {
  return (useUnifiedStore().customEffectItems || [])
    .filter(
      (item) =>
        item.trackId === trackId &&
        isTimeRangeOverlapping(
          { start, end },
          { start: item.timeRange.timelineStartTime, end: item.timeRange.timelineEndTime },
        ),
    )
    .map((item) => item.id)
}

async function insertEffectPackage(params: {
  path: string
  directoryId: string
  trackId: string
  startFrame: number
  startTimecode: string
  durationArg: { frames: number; timecode: string } | null
}) {
  const store = useUnifiedStore()
  const track = store.getTrack(params.trackId)
  if (!track) {
    throw new LibraryToolError('track_not_found', '目标轨道不存在。', { trackId: params.trackId })
  }
  if (track.type !== 'effect') {
    throw new LibraryToolError('invalid_track_type', '效果包只能插入 effect 轨道。', {
      trackType: track.type,
    })
  }

  try {
    await customEffectPackageRepository.readPackage(params.directoryId)
  } catch (error) {
    throw new LibraryToolError(
      'effect_package_invalid',
      error instanceof Error ? error.message : String(error),
    )
  }

  const durationFrames = params.durationArg?.frames ?? CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES
  if (durationFrames <= 0) {
    throw new LibraryToolError('invalid_arguments', 'duration 必须大于 0。')
  }

  let item
  try {
    item = await store.createCustomEffectItem(
      params.directoryId,
      params.trackId,
      params.startFrame,
      durationFrames,
    )
  } catch (error) {
    throw new LibraryToolError(
      'effect_package_invalid',
      error instanceof Error ? error.message : String(error),
    )
  }

  const endFrame = params.startFrame + durationFrames
  const overlapClipIds = collectOverlappingEffectClipIds(
    params.trackId,
    params.startFrame,
    endFrame,
  ).filter((id) => id !== item.id)

  return buildToolSuccess('insert_asset', {
    clipId: item.id,
    path: params.path,
    trackId: params.trackId,
    start: params.startTimecode,
    end: framesToTimecode(endFrame),
    ...(overlapClipIds.length > 0
      ? {
          warning: `已插入，但与同轨 ${overlapClipIds.length} 个片段重叠。`,
          overlapClipIds,
        }
      : {}),
  })
}

export async function executeInsertAsset(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  try {
    assertCurrent(context)
    const path = readRequiredString(args, 'path')
    const trackId = readRequiredString(args, 'trackId')
    const start = parseTimecodeArg('insert_asset', args.start, 'start')!
    const clipStart = parseTimecodeArg('insert_asset', args.clipStart, 'clipStart')
    const clipEnd = parseTimecodeArg('insert_asset', args.clipEnd, 'clipEnd')
    const duration = parseTimecodeArg('insert_asset', args.duration, 'duration')

    const entry = resolveLibraryEntry(path)
    if (entry.kind === 'directory') {
      if (!isCustomEffectDirectory(entry.directory)) {
        throw new LibraryToolError(
          'is_directory',
          '普通文件夹不能直接插入，请先用 glob_files 定位文件。',
          {
            path: entry.path,
          },
        )
      }
      return await insertEffectPackage({
        path: entry.path,
        directoryId: entry.directory.id,
        trackId,
        startFrame: start.frames,
        startTimecode: start.timecode,
        durationArg: duration,
      })
    }

    const asset = entry.asset
    if (!isMediaAsset(asset)) {
      throw new LibraryToolError('unsupported_asset_type', '只有媒体素材或效果包可以插入时间轴。', {
        path: entry.path,
        family: asset.family,
      })
    }

    const store = useUnifiedStore()
    const track = store.getTrack(trackId)
    if (!track) {
      throw new LibraryToolError('track_not_found', '目标轨道不存在。', { trackId })
    }
    const expectedTrackType = asset.mediaType === 'audio' ? 'audio' : 'video'
    if (track.type !== expectedTrackType) {
      throw new LibraryToolError('invalid_track_type', '素材类型与目标轨道类型不匹配。', {
        mediaType: asset.mediaType,
        trackType: track.type,
      })
    }

    if ((clipStart === null) !== (clipEnd === null)) {
      throw new LibraryToolError('invalid_source_range', 'clipStart 与 clipEnd 必须成对出现。')
    }

    let mediaItem
    try {
      mediaItem = await ensureMediaReadyForInsert(asset.id)
    } catch (error) {
      throw new LibraryToolError(
        'asset_not_ready',
        error instanceof Error ? error.message : '素材尚未就绪。',
      )
    }
    assertCurrent(context)
    if (mediaItem.mediaStatus !== 'ready') {
      throw new LibraryToolError('asset_not_ready', `素材尚未就绪：${mediaItem.mediaStatus}`)
    }

    const availableDuration = mediaItem.duration
    if (typeof availableDuration !== 'number' || availableDuration <= 0) {
      throw new LibraryToolError('asset_not_ready', '素材时长不可用。')
    }
    const sourceStart = clipStart?.frames ?? 0
    const sourceEnd = clipEnd?.frames ?? availableDuration
    if (sourceStart < 0 || sourceEnd <= sourceStart || sourceEnd > availableDuration) {
      throw new LibraryToolError('invalid_source_range', '源素材区间无效或超出素材时长。', {
        availableDuration,
        clipStart: clipStart?.timecode ?? null,
        clipEnd: clipEnd?.timecode ?? null,
      })
    }

    let nextItem
    try {
      nextItem = buildTimelineItemFromMedia({
        mediaItem,
        trackId,
        timelineStartTime: start.frames,
        clipStart: sourceStart,
        clipEnd: sourceEnd,
      })
    } catch (error) {
      throw new LibraryToolError(
        'invalid_source_range',
        error instanceof Error ? error.message : '无法构建时间轴片段。',
      )
    }

    const overlapClipIds = collectOverlappingMediaClipIds(
      trackId,
      nextItem.timeRange.timelineStartTime,
      nextItem.timeRange.timelineEndTime,
    )
    const { createAddTimelineItemCommand } = createTimelineCommandHelpers()
    await executeSingleCommand(createAddTimelineItemCommand(nextItem))
    assertCurrent(context)

    return buildToolSuccess('insert_asset', {
      clipId: nextItem.id,
      path: entry.path,
      trackId,
      start: start.timecode,
      end: framesToTimecode(nextItem.timeRange.timelineEndTime),
      ...(overlapClipIds.length > 0
        ? {
            warning: `已插入，但与同轨 ${overlapClipIds.length} 个片段重叠。`,
            overlapClipIds,
          }
        : {}),
    })
  } catch (error) {
    return buildLibraryToolFailure('insert_asset', error)
  }
}

export const insertAssetTool: ToolDefinition = {
  name: 'insert_asset',
  execute: executeInsertAsset,
} as ToolDefinition

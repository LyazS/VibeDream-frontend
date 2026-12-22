/**
 * read_tracks 工具实现
 * 批量读取轨道上的时间轴项目列表，返回 JSON envelope
 */

import { useUnifiedStore } from '@/core/unifiedStore'
import { framesToTimecode } from '@/core/utils/timeUtils'
import type { ToolDefinition } from './types'
import { isValidAgentToolTimecode, parseAgentToolTimecode } from './utils/timecode'
import { buildToolError, buildToolSuccess } from './utils/result'

const MAX_TRACK_IDS = 10

interface ReadTracksSuccessEntry {
  trackId: string
  items: Array<Record<string, unknown>>
  total: number
}

interface ReadTracksFailureEntry {
  trackId: string
  error: string
}

type ReadTracksEntry = ReadTracksSuccessEntry | ReadTracksFailureEntry

class ReadTracksValidationError extends Error {}

function normalizeTrackIds(trackIds: unknown): {
  requestedTotal: number
  normalizedTrackIds: string[]
} {
  if (!Array.isArray(trackIds) || trackIds.length === 0) {
    throw new ReadTracksValidationError('trackIds 是必填项，且必须是非空数组。')
  }

  if (trackIds.length > MAX_TRACK_IDS) {
    throw new ReadTracksValidationError(`trackIds 最多只能包含 ${MAX_TRACK_IDS} 个轨道 ID。`)
  }

  const normalized: string[] = []
  const seen = new Set<string>()

  for (const trackId of trackIds) {
    const normalizedTrackId = typeof trackId === 'string' ? trackId.trim() : ''
    if (!normalizedTrackId) {
      throw new ReadTracksValidationError('trackIds 只能包含非空字符串。')
    }
    if (seen.has(normalizedTrackId)) {
      continue
    }
    seen.add(normalizedTrackId)
    normalized.push(normalizedTrackId)
  }

  return {
    requestedTotal: trackIds.length,
    normalizedTrackIds: normalized,
  }
}

/**
 * read_tracks 工具执行函数
 *
 * 获取一个或多个指定轨道上的时间轴项目列表。
 *
 * @param args - 工具参数
 * @param args.trackIds - 轨道ID数组
 * @param args.start - 共享筛选开始时间（时间码格式）
 * @param args.end - 共享筛选结束时间（时间码格式）
 * @returns JSON 格式的轨道项目列表
 */
export async function executeReadTracks(args: Record<string, unknown>) {
  const { trackIds, start, end } = args

  try {
    const { requestedTotal, normalizedTrackIds } = normalizeTrackIds(trackIds)

    if (
      (start && (typeof start !== 'string' || !isValidAgentToolTimecode(start))) ||
      (end && (typeof end !== 'string' || !isValidAgentToolTimecode(end)))
    ) {
      return buildToolError(
        'read_tracks',
        'invalid_timecode',
        'start 或 end 不是合法的时间码，格式应为 HH:MM:SS+FF。',
        { start, end },
      )
    }

    const startFrames = typeof start === 'string' && start ? parseAgentToolTimecode(start) : 0
    const endFrames = typeof end === 'string' && end ? parseAgentToolTimecode(end) : Infinity

    if (startFrames > endFrames) {
      return buildToolError('read_tracks', 'invalid_time_range', 'start 不能晚于 end。', {
        start,
        end,
      })
    }

    const store = useUnifiedStore()
    const timelineItems = [...(store.timelineItems || []), ...(store.customEffectItems || [])]

    const tracks: ReadTracksEntry[] = normalizedTrackIds.map((trackId) => {
      const track = store.getTrack(trackId)
      if (!track) {
        return {
          trackId,
          error: `未找到 ID "${trackId}" 的轨道。请使用 list_tracks 查看正确的轨道 ID。`,
        }
      }

      const items = timelineItems
        .filter((item) => {
          const { timelineStartTime, timelineEndTime } = item.timeRange
          // Overlap match: any clip intersecting the filter window should be included.
          return (
            trackId === item.trackId &&
            startFrames < timelineEndTime &&
            endFrames > timelineStartTime
          )
        })
        .sort((left, right) => left.timeRange.timelineStartTime - right.timeRange.timelineStartTime)
        .map((item) => ({
          itemId: item.id,
          start: framesToTimecode(item.timeRange.timelineStartTime),
          end: framesToTimecode(item.timeRange.timelineEndTime),
          ...(item.itemKind === 'custom-effect'
            ? { itemType: 'custom-effect' }
            : {
                itemType: 'clip',
                mediaId: item.mediaItemId || undefined,
                mediaType: item.mediaType,
              }),
        }))
      return {
        trackId: track.id,
        items,
        total: items.length,
      }
    })

    const failedTotal = tracks.filter((track) => 'error' in track).length
    const filter =
      start || end
        ? {
            start: start || null,
            end: end || null,
          }
        : undefined

    return buildToolSuccess('read_tracks', {
      tracks,
      requestedTotal,
      total: normalizedTrackIds.length,
      failedTotal,
      filter,
    })
  } catch (error) {
    return buildToolError(
      'read_tracks',
      error instanceof ReadTracksValidationError ? 'invalid_arguments' : 'internal_error',
      error instanceof Error ? error.message : String(error),
    )
  }
}

/**
 * read_tracks 工具定义
 * 供 index.ts 注册使用
 * @deprecated 仅供旧模式兼容。PTC 请用 timeline.tracks({ includeClips: true }) 或 timeline.clips。
 */
export const readTracksTool: ToolDefinition = {
  name: 'read_tracks',
  execute: executeReadTracks,
} as ToolDefinition

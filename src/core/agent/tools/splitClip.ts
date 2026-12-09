import { framesToTimecode } from '@/core/utils/timeUtils'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { ToolDefinition } from './types'
import { buildToolError, buildToolSuccess } from './utils/result'
import {
  createTimelineCommandHelpers,
  executeSingleCommand,
  parseRequiredTimecode,
} from './timelineEditShared'

function buildEffectSplitClips(
  store: ReturnType<typeof useUnifiedStore>,
  trackId: string,
  boundaries: number[],
) {
  return store.customEffectItems
    .filter((item) => item.trackId === trackId)
    .filter(
      (item) =>
        item.timeRange.timelineStartTime >= boundaries[0]! &&
        item.timeRange.timelineEndTime <= boundaries[boundaries.length - 1]!,
    )
    .filter((item) =>
      boundaries.some((boundary, index) => {
        const nextBoundary = boundaries[index + 1]
        return (
          nextBoundary !== undefined &&
          item.timeRange.timelineStartTime === boundary &&
          item.timeRange.timelineEndTime === nextBoundary
        )
      }),
    )
    .sort((left, right) => left.timeRange.timelineStartTime - right.timeRange.timelineStartTime)
    .map((item) => ({
      clipId: item.id,
      start: framesToTimecode(item.timeRange.timelineStartTime),
      end: framesToTimecode(item.timeRange.timelineEndTime),
    }))
}

export async function executeSplitClip(args: Record<string, unknown>) {
  const { clipId, splitTimes } = args

  if (typeof clipId !== 'string' || !clipId) {
    return buildToolError('split_clip', 'invalid_arguments', 'clipId 是必填字符串。')
  }

  if (!Array.isArray(splitTimes) || splitTimes.length === 0) {
    return buildToolError('split_clip', 'invalid_arguments', 'splitTimes 必须是非空时间码数组。')
  }

  try {
    const { store, createSplitTimelineItemCommand } = createTimelineCommandHelpers()
    const clip = store.getTimelineItem(clipId)
    const effectClip = store.getCustomEffectItem(clipId)
    if (!clip && effectClip) {
      const parsedFrames: number[] = []
      for (const splitTime of splitTimes) {
        const parsed = parseRequiredTimecode('split_clip', splitTime, 'splitTimes')
        if (!parsed.ok) return parsed.error
        parsedFrames.push(parsed.frames)
      }
      const uniqueSortedFrames = Array.from(new Set(parsedFrames)).sort((a, b) => a - b)
      for (const frame of uniqueSortedFrames) {
        if (
          frame <= effectClip.timeRange.timelineStartTime ||
          frame >= effectClip.timeRange.timelineEndTime
        ) {
          return buildToolError(
            'split_clip',
            'invalid_split_time',
            `分割点 ${framesToTimecode(frame)} 必须位于片段内部，不能等于边界。`,
            { clipId, splitTime: framesToTimecode(frame) },
          )
        }
      }

      const originalStart = effectClip.timeRange.timelineStartTime
      const originalEnd = effectClip.timeRange.timelineEndTime
      let currentClipId = clipId
      for (const frame of uniqueSortedFrames) {
        const didSplit = await store.splitCustomEffectItem(currentClipId, frame)
        if (!didSplit) {
          return buildToolError('split_clip', 'invalid_split_time', '自定义效果片段分割失败。', {
            clipId,
          })
        }
        currentClipId =
          store.customEffectItems.find(
            (item) =>
              item.trackId === effectClip.trackId && item.timeRange.timelineStartTime === frame,
          )?.id ?? currentClipId
      }

      const boundaries = [originalStart, ...uniqueSortedFrames, originalEnd]
      return buildToolSuccess(
        'split_clip',
        {
          originalClipId: clipId,
          splitTimes: uniqueSortedFrames.map((frame) => framesToTimecode(frame)),
          newClips: buildEffectSplitClips(store, effectClip.trackId, boundaries),
        },
        `已将 ${clipId} 按 ${uniqueSortedFrames.length} 个时间点切分。`,
      )
    }

    if (!clip) {
      return buildToolError(
        'split_clip',
        'clip_not_found',
        `未找到片段 ${clipId}。请使用 read_tracks 或 read_item 确认正确 ID。`,
        { clipId },
      )
    }

    const parsedFrames: number[] = []
    for (const splitTime of splitTimes) {
      const parsed = parseRequiredTimecode('split_clip', splitTime, 'splitTimes')
      if (!parsed.ok) {
        return parsed.error
      }
      parsedFrames.push(parsed.frames)
    }

    const uniqueSortedFrames = Array.from(new Set(parsedFrames)).sort((a, b) => a - b)

    for (const frame of uniqueSortedFrames) {
      if (frame <= clip.timeRange.timelineStartTime || frame >= clip.timeRange.timelineEndTime) {
        return buildToolError(
          'split_clip',
          'invalid_split_time',
          `分割点 ${framesToTimecode(frame)} 必须位于片段内部，不能等于边界。`,
          {
            clipId,
            splitTime: framesToTimecode(frame),
          },
        )
      }
    }

    await executeSingleCommand(createSplitTimelineItemCommand(clip, uniqueSortedFrames))

    const segmentBoundaries = [
      clip.timeRange.timelineStartTime,
      ...uniqueSortedFrames,
      clip.timeRange.timelineEndTime,
    ]
    const clips = store.timelineItems
      .filter((item) => item.trackId === clip.trackId)
      .filter(
        (item) =>
          item.timeRange.timelineStartTime >= clip.timeRange.timelineStartTime &&
          item.timeRange.timelineEndTime <= clip.timeRange.timelineEndTime,
      )
      .filter((item) =>
        segmentBoundaries.some((boundary, index) => {
          if (index === segmentBoundaries.length - 1) {
            return false
          }

          const nextBoundary = segmentBoundaries[index + 1]
          return (
            item.timeRange.timelineStartTime === boundary &&
            item.timeRange.timelineEndTime === nextBoundary
          )
        }),
      )
      .sort((a, b) => a.timeRange.timelineStartTime - b.timeRange.timelineStartTime)
      .map((item) => ({
        clipId: item.id,
        start: framesToTimecode(item.timeRange.timelineStartTime),
        end: framesToTimecode(item.timeRange.timelineEndTime),
      }))

    return buildToolSuccess(
      'split_clip',
      {
        originalClipId: clipId,
        splitTimes: uniqueSortedFrames.map((frame) => framesToTimecode(frame)),
        newClips: clips,
      },
      `已将 ${clipId} 按 ${uniqueSortedFrames.length} 个时间点切分。`,
    )
  } catch (error) {
    return buildToolError(
      'split_clip',
      'internal_error',
      error instanceof Error ? error.message : String(error),
    )
  }
}

export const splitClipTool: ToolDefinition = {
  name: 'split_clip',
  execute: executeSplitClip,
} as ToolDefinition

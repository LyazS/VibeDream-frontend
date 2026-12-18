import { resolveClipCut, type ClipCut } from '@/core/utils/clipCut'
import { framesToTimecode } from '@/core/utils/timeUtils'
import type { ToolDefinition } from './types'
import { buildToolError, buildToolSuccess } from './utils/result'
import {
  createTimelineCommandHelpers,
  executeSingleCommand,
  parseRequiredTimecode,
} from './timelineEditShared'

export async function executeSplitClip(args: Record<string, unknown>) {
  const { clipId, timeBase, splitTimes } = args

  if (typeof clipId !== 'string' || !clipId) {
    return buildToolError('split_clip', 'invalid_arguments', 'clipId 是必填字符串。')
  }

  if (timeBase !== 'source' && timeBase !== 'timeline') {
    return buildToolError('split_clip', 'invalid_arguments', 'timeBase 必须为 source 或 timeline。')
  }
  if (!Array.isArray(splitTimes) || splitTimes.length === 0) {
    return buildToolError('split_clip', 'invalid_arguments', 'splitTimes 必须是非空时间码数组。')
  }

  try {
    const { store, createSplitTimelineItemCommand } = createTimelineCommandHelpers()
    const clip = store.getTimelineItem(clipId)
    if (!clip && store.getCustomEffectItem(clipId)) {
      return buildToolError(
        'split_clip',
        'unsupported_clip_type',
        '自定义效果不支持切分。调整作用区间请用 resize_effect。',
        { clipId },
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

    const hasSource = clip.mediaType === 'video' || clip.mediaType === 'audio'
    if (timeBase === 'source' && !hasSource) {
      return buildToolError(
        'split_clip',
        'unsupported_clip_type',
        '只有音视频片段支持原素材时间。图片请使用 timeBase="timeline"。',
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

    const range = clip.timeRange
    const cuts: ClipCut[] = []
    let lastTimeline = range.timelineStartTime
    let lastSource = range.clipStartTime
    for (const frame of uniqueSortedFrames) {
      const cut = resolveClipCut(range, frame, timeBase)
      if (
        !(cut.timelineFrame > lastTimeline && cut.timelineFrame < range.timelineEndTime) ||
        (hasSource && !(cut.sourceFrame > lastSource && cut.sourceFrame < range.clipEndTime))
      ) {
        return buildToolError(
          'split_clip',
          'invalid_split_time',
          `切点 ${framesToTimecode(frame)} 必须位于片段内部，变速换算后也不能与边界或其他切点重合。`,
          {
            clipId,
            splitTime: framesToTimecode(frame),
          },
        )
      }
      cuts.push(cut)
      lastTimeline = cut.timelineFrame
      lastSource = cut.sourceFrame
    }

    const command = createSplitTimelineItemCommand(clip, cuts)
    await executeSingleCommand(command)
    const clips = command.splitItemIds.map((id) => {
      const item = store.getTimelineItem(id)
      if (!item) throw new Error(`找不到切分后的片段 ${id}，请使用 read_tracks 核实时间轴。`)
      const { timelineStartTime, timelineEndTime, clipStartTime, clipEndTime } = item.timeRange
      return {
        clipId: id,
        start: framesToTimecode(timelineStartTime),
        end: framesToTimecode(timelineEndTime),
        ...(hasSource
          ? { clipStart: framesToTimecode(clipStartTime), clipEnd: framesToTimecode(clipEndTime) }
          : {}),
      }
    })

    return buildToolSuccess(
      'split_clip',
      {
        originalClipId: clipId,
        timeBase,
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

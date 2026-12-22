import { useUnifiedStore } from '@/core/unifiedStore'
import { framesToTimecode } from '@/core/utils/timeUtils'
import { collectOverlappingEffectClipIds, parseRequiredTimecode } from './timelineEditShared'
import type { ToolDefinition } from './types'
import { buildToolError, buildToolException, buildToolSuccess } from './utils/result'

const tool = 'resize_effect'

export async function executeResizeEffect(args: Record<string, unknown>) {
  const { clipId, start, end } = args
  if (typeof clipId !== 'string' || !clipId || (start === undefined && end === undefined)) {
    return buildToolError(tool, 'invalid_arguments', '请指定 clipId，并至少提供 start 或 end。')
  }

  try {
    const store = useUnifiedStore()
    const item = store.getCustomEffectItem(clipId)
    if (!item) {
      return store.getTimelineItem(clipId)
        ? buildToolError(
            tool,
            'unsupported_clip_type',
            '仅支持自定义效果，媒体片段请使用 trim_clip。',
            { clipId },
          )
        : buildToolError(tool, 'clip_not_found', '未找到效果项，请用 read_tracks 确认 ID。', {
            clipId,
          })
    }

    const from = start === undefined ? undefined : parseRequiredTimecode(tool, start, 'start')
    if (from && !from.ok) return from.error
    const to = end === undefined ? undefined : parseRequiredTimecode(tool, end, 'end')
    if (to && !to.ok) return to.error

    const current = item.timeRange
    const timelineStartTime = from?.frames ?? current.timelineStartTime
    const timelineEndTime = to?.frames ?? current.timelineEndTime
    if (timelineStartTime < 0 || timelineEndTime <= timelineStartTime) {
      return buildToolError(tool, 'invalid_range', '效果起点不得早于零，结束帧必须晚于开始帧。', {
        clipId,
      })
    }

    const before = {
      start: framesToTimecode(current.timelineStartTime),
      end: framesToTimecode(current.timelineEndTime),
    }
    const overlapClipIds = collectOverlappingEffectClipIds(
      item.trackId,
      timelineStartTime,
      timelineEndTime,
      clipId,
    )
    await store.resizeCustomEffectItem(clipId, { timelineStartTime, timelineEndTime })
    return buildToolSuccess(tool, {
      clipId,
      before,
      after: { start: framesToTimecode(timelineStartTime), end: framesToTimecode(timelineEndTime) },
      ...(overlapClipIds.length ? { warning: '发生同轨重叠', overlapClipIds } : {}),
    })
  } catch (error) {
    return buildToolException(tool, error)
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 clip.resize。 */
export const resizeEffectTool: ToolDefinition = { name: tool, execute: executeResizeEffect }

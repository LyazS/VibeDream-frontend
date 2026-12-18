import { areUnifiedTimeRangesEqual } from '@/core/types/timeRange'
import { useUnifiedStore } from '@/core/unifiedStore'
import { resolveClipCut } from '@/core/utils/clipCut'
import { detectSceneCuts } from '@/core/utils/sceneDetection'
import { framesToTimecode } from '@/core/utils/timeUtils'
import { startSceneDetectionProgress } from './sceneDetectionProgress'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolError, buildToolException } from './utils/result'

const TOOL = 'detect_scenes'

export async function executeDetectScenes(
  { clipId }: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  if (typeof clipId !== 'string' || !clipId.trim()) {
    return buildToolError(TOOL, 'invalid_arguments', 'clipId 必须是非空字符串。')
  }

  const store = useUnifiedStore()
  const clip = store.getTimelineItem(clipId)
  if (!clip && !store.getCustomEffectItem(clipId)) {
    return buildToolError(TOOL, 'clip_not_found', '未找到片段，请用 read_tracks 确认片段 ID。')
  }
  if (clip?.mediaType !== 'video') {
    return buildToolError(TOOL, 'unsupported_clip_type', '智能分镜仅支持时间轴视频片段。')
  }
  if (clip.timelineStatus !== 'ready') {
    return buildToolError(TOOL, 'clip_not_ready', '视频片段尚未就绪。')
  }

  const { mediaItemId } = clip
  const range = { ...clip.timeRange }
  const progress = startSceneDetectionProgress(context.toolCallId, context.signal)
  try {
    const cuts = await detectSceneCuts(clip, store.getMediaItem(mediaItemId), {
      signal: context.signal,
      ...progress.callbacks,
    })
    if (!context.isCurrent() || store.projectId !== context.projectId) {
      return buildToolError(TOOL, 'workspace_changed', '检测期间工程或会话已变化。')
    }
    const current = store.getTimelineItem(clipId)
    if (
      current?.timelineStatus !== 'ready' ||
      current.mediaItemId !== mediaItemId ||
      !areUnifiedTimeRangesEqual(current.timeRange, range)
    ) {
      return buildToolError(TOOL, 'clip_changed', '检测期间片段已变化，请重新读取后再检测。')
    }
    // 慢放时若多个时间轴帧对应同一源帧，只保留一个可切分的源切点。
    const sourceCuts = new Set<number>()
    for (const frame of cuts) {
      const { sourceFrame } = resolveClipCut(range, frame, 'timeline')
      if (sourceFrame > range.clipStartTime && sourceFrame < range.clipEndTime) {
        sourceCuts.add(sourceFrame)
      }
    }
    const splitTimes = Array.from(sourceCuts, framesToTimecode)
    return { success: true, output: JSON.stringify({ splitTimes }) }
  } catch (error) {
    if (context.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      return buildToolError(TOOL, 'cancelled', '智能分镜已取消。')
    }
    return buildToolException(TOOL, error)
  } finally {
    progress.dispose()
  }
}

export const detectScenesTool: ToolDefinition = {
  name: TOOL,
  execute: executeDetectScenes,
}

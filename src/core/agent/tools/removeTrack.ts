import type { ToolDefinition } from './types'
import { createTrackCommandHelpers, executeSingleTrackCommand } from './trackEditShared'

export async function executeRemoveTrack(args: Record<string, unknown>) {
  const { trackId } = args

  if (typeof trackId !== 'string' || !trackId) {
    return {
      success: false,
      output: JSON.stringify({ tool: 'remove_track', error: 'trackId 是必填字符串。' }, null, 2),
      error: 'trackId 是必填字符串。',
    }
  }

  try {
    const { store, createRemoveTrackCommand } = createTrackCommandHelpers()
    const track = store.getTrack(trackId)
    if (!track) {
      const message = `未找到轨道 ${trackId}。请使用 list_tracks 查看正确轨道 ID。`
      return {
        success: false,
        output: JSON.stringify({ tool: 'remove_track', error: message }, null, 2),
        error: message,
      }
    }

    if (store.tracks.length <= 1) {
      return {
        success: false,
        output: JSON.stringify({ tool: 'remove_track', error: '不能删除最后一个轨道。' }, null, 2),
        error: '不能删除最后一个轨道。',
      }
    }

    await executeSingleTrackCommand(createRemoveTrackCommand(trackId))

    return {
      success: true,
      output: JSON.stringify(
        {
          tool: 'remove_track',
          trackId,
        },
        null,
        2,
      ),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      success: false,
      output: JSON.stringify({ tool: 'remove_track', error: message }, null, 2),
      error: message,
    }
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 timeline.removeTrack。 */
export const removeTrackTool: ToolDefinition = {
  name: 'remove_track',
  execute: executeRemoveTrack,
} as ToolDefinition

import type { ToolDefinition } from './types'
import { ClipPropertyEditService } from './clip-property/ClipPropertyEditService'
import { buildToolException, buildToolSuccess } from './utils/result'
import { isRecord } from '@/utils/typeGuards'

export async function executeUpdateItem(args: Record<string, unknown>) {
  try {
    if (typeof args.itemId !== 'string' || !args.itemId) throw new Error('itemId 为必填项。')
    if (!isRecord(args.match) || !isRecord(args.apply)) {
      throw new Error('match 和 apply 必须是对象。')
    }
    const data = await new ClipPropertyEditService().updateClipProperties({
      clipId: args.itemId,
      match: args.match,
      apply: args.apply,
    })
    return buildToolSuccess('update_item', {
      ...data,
      itemId: args.itemId,
    })
  } catch (error) {
    return buildToolException('update_item', error)
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 clip.update。 */
export const updateItemTool: ToolDefinition = {
  name: 'update_item',
  execute: executeUpdateItem,
} as ToolDefinition

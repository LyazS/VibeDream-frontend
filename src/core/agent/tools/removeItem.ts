import { useUnifiedStore } from '@/core/unifiedStore'
import type { ToolDefinition } from './types'
import { buildToolException, buildToolSuccess } from './utils/result'

export async function executeRemoveItem(args: Record<string, unknown>) {
  try {
    if (!Array.isArray(args.itemIds) || args.itemIds.length === 0) {
      throw new Error('itemIds 必须是非空数组。')
    }

    const itemIds = Array.from(
      new Set(
        args.itemIds.map((itemId) => {
          if (typeof itemId !== 'string' || itemId.length === 0) {
            throw new Error('itemIds 只能包含非空字符串。')
          }
          return itemId
        }),
      ),
    )
    const store = useUnifiedStore()
    const items = itemIds.map((itemId) => {
      if (store.getTimelineItem(itemId)) {
        return { itemId, type: 'media' as const }
      }
      if (store.getCustomEffectItem(itemId)) {
        return { itemId, type: 'custom-effect' as const }
      }
      throw new Error(`未找到时间轴片段 ${itemId}。`)
    })

    for (const item of items) {
      if (item.type === 'custom-effect') {
        await store.removeCustomEffectItem(item.itemId)
      } else {
        await store.removeTimelineItemWithHistory(item.itemId)
      }
    }

    return buildToolSuccess('remove_item', { removedItemIds: itemIds })
  } catch (error) {
    return buildToolException('remove_item', error)
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 clip.remove。 */
export const removeItemTool: ToolDefinition = {
  name: 'remove_item',
  execute: executeRemoveItem,
} as ToolDefinition

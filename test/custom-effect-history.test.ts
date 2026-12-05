import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import {
  createCustomEffectDuplicate,
  createCustomEffectTimelineItem,
  createCustomEffectSplitRight,
} from '@/core/custom-effects/timelineItem'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { AddCustomEffectTimelineItemCommand } from '@/core/modules/commands/AddCustomEffectTimelineItemCommand'
import { MoveCustomEffectTimelineItemCommand } from '@/core/modules/commands/MoveCustomEffectTimelineItemCommand'
import { RemoveCustomEffectTimelineItemCommand } from '@/core/modules/commands/RemoveCustomEffectTimelineItemCommand'
import { SplitCustomEffectTimelineItemCommand } from '@/core/modules/commands/SplitCustomEffectTimelineItemCommand'
import { SetCustomEffectParamsCommand } from '@/core/modules/commands/SetCustomEffectParamsCommand'

function createOperations() {
  const customEffectItems = ref<CustomEffectTimelineItemData[]>([])
  return {
    customEffectItems,
    addCustomEffectItem: async (item: CustomEffectTimelineItemData) => {
      customEffectItems.value.push(item)
    },
    removeCustomEffectItem: async (itemId: string) => {
      customEffectItems.value = customEffectItems.value.filter((item) => item.id !== itemId)
    },
    getCustomEffectItem: (itemId: string) =>
      customEffectItems.value.find((item) => item.id === itemId),
    setCustomEffectItemTimeRange: (
      itemId: string,
      timeRange: Partial<CustomEffectTimelineItemData['timeRange']>,
    ) => {
      const item = customEffectItems.value.find((candidate) => candidate.id === itemId)
      if (!item) return
      item.timeRange = { ...item.timeRange, ...timeRange }
    },
    setCustomEffectItemParams: (itemId: string, params: Record<string, unknown> | undefined) => {
      const item = customEffectItems.value.find((candidate) => candidate.id === itemId)
      if (!item) return
      item.effectParams = params ? { ...params } : undefined
    },
  }
}

describe('custom effect timeline history commands', () => {
  it('supports add, move, split, remove and undo/redo snapshots', async () => {
    const operations = createOperations()
    const item = createCustomEffectTimelineItem({
      effectDirectoryId: 'dir_effect',
      trackId: 'track_effect',
      startFrame: 10,
      durationFrames: 20,
    })

    const add = new AddCustomEffectTimelineItemCommand(item, operations)
    await add.execute()
    expect(operations.customEffectItems.value).toHaveLength(1)
    await add.undo()
    expect(operations.customEffectItems.value).toHaveLength(0)
    await add.execute()

    const current = operations.getCustomEffectItem(item.id)!
    const oldRange = { ...current.timeRange }
    const newRange = {
      ...oldRange,
      timelineStartTime: 30,
      timelineEndTime: 50,
      clipEndTime: 20,
    }
    const move = new MoveCustomEffectTimelineItemCommand(
      item.id,
      oldRange,
      newRange,
      'track_effect',
      'track_effect_2',
      operations,
    )
    await move.execute()
    expect(operations.getCustomEffectItem(item.id)?.timeRange.timelineStartTime).toBe(30)
    expect(operations.getCustomEffectItem(item.id)?.trackId).toBe('track_effect_2')
    await move.undo()
    expect(operations.getCustomEffectItem(item.id)?.timeRange.timelineStartTime).toBe(10)
    expect(operations.getCustomEffectItem(item.id)?.trackId).toBe('track_effect')

    const beforeSplit = { ...operations.getCustomEffectItem(item.id)! }
    const right = createCustomEffectSplitRight(operations.getCustomEffectItem(item.id)!, 20)
    const split = new SplitCustomEffectTimelineItemCommand(
      item.id,
      beforeSplit,
      { ...beforeSplit.timeRange, timelineEndTime: 20, clipEndTime: 10 },
      right,
      operations,
    )
    await split.execute()
    expect(operations.customEffectItems.value).toHaveLength(2)
    await split.undo()
    expect(operations.customEffectItems.value).toHaveLength(1)
    await split.execute()
    expect(operations.customEffectItems.value).toHaveLength(2)

    const remove = new RemoveCustomEffectTimelineItemCommand(item, operations)
    await remove.execute()
    expect(operations.customEffectItems.value).toHaveLength(1)
    await remove.undo()
    expect(operations.customEffectItems.value).toHaveLength(2)
  })

  it('applies and undoes effect parameter changes', async () => {
    const operations = createOperations()
    const item = createCustomEffectTimelineItem({
      effectDirectoryId: 'dir_effect',
      trackId: 'track_effect',
      startFrame: 0,
      durationFrames: 20,
      effectParams: { intensity: 1, angle: 0 },
    })
    await new AddCustomEffectTimelineItemCommand(item, operations).execute()

    const command = new SetCustomEffectParamsCommand(
      item.id,
      { intensity: 1, angle: 0 },
      { intensity: 0.5, angle: 45 },
      operations,
    )
    await command.execute()
    expect(operations.getCustomEffectItem(item.id)?.effectParams).toEqual({
      intensity: 0.5,
      angle: 45,
    })

    await command.undo()
    expect(operations.getCustomEffectItem(item.id)?.effectParams).toEqual({
      intensity: 1,
      angle: 0,
    })
  })

  it('duplicates an effect item with a fresh id and independent params', async () => {
    const operations = createOperations()
    const item = createCustomEffectTimelineItem({
      effectDirectoryId: 'dir_effect',
      trackId: 'track_effect',
      startFrame: 0,
      durationFrames: 20,
      effectParams: { intensity: 1.25, palette: 'neon' },
    })
    await new AddCustomEffectTimelineItemCommand(item, operations).execute()

    const duplicate = createCustomEffectDuplicate(item)
    expect(duplicate.id).not.toBe(item.id)
    expect(duplicate.timeRange).toEqual({
      timelineStartTime: 20,
      timelineEndTime: 40,
      clipStartTime: 0,
      clipEndTime: 20,
    })
    expect(duplicate.effectParams).toEqual(item.effectParams)
    expect(duplicate.effectParams).not.toBe(item.effectParams)

    await new AddCustomEffectTimelineItemCommand(duplicate, operations).execute()
    expect(operations.customEffectItems.value.map((candidate) => candidate.id)).toEqual([
      item.id,
      duplicate.id,
    ])
  })
})

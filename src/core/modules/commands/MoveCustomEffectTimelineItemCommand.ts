import { copyCustomEffectTimeRange } from '@/core/custom-effects/timing'
import type {
  CustomEffectTimeRange,
  CustomEffectTimelineItemData,
} from '@/core/custom-effects/types'
import { historyLabels } from '@/core/modules/historyLabel'
import {
  CustomEffectCommandBase,
  requireCustomEffectItem,
  type CustomEffectTimelineOperations,
} from './CustomEffectCommandBase'

export class MoveCustomEffectTimelineItemCommand extends CustomEffectCommandBase {
  private readonly oldRange: CustomEffectTimeRange
  private readonly newRange: CustomEffectTimeRange

  constructor(
    private readonly itemId: string,
    oldRange: CustomEffectTimeRange,
    newRange: CustomEffectTimeRange,
    private readonly oldTrackId: string,
    private readonly newTrackId: string,
    operations: CustomEffectTimelineOperations,
    readonly historyLabel = historyLabels.moveTimelineItem(),
  ) {
    super(operations)
    this.oldRange = copyCustomEffectTimeRange(oldRange, itemId)
    this.newRange = copyCustomEffectTimeRange(newRange, itemId)
  }

  async execute(): Promise<void> {
    const item = requireCustomEffectItem(this.operations, this.itemId, '移动')
    this.apply(item, this.newRange, this.newTrackId)
  }

  async undo(): Promise<void> {
    const item = requireCustomEffectItem(this.operations, this.itemId, '撤销移动')
    this.apply(item, this.oldRange, this.oldTrackId)
  }

  private apply(
    item: CustomEffectTimelineItemData,
    range: CustomEffectTimeRange,
    trackId: string,
  ): void {
    this.operations.setCustomEffectItemTimeRange(this.itemId, range)
    item.trackId = trackId
  }
}

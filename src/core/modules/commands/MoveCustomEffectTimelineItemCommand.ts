import type { UnifiedTimeRange } from '@/core/types/timeRange'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { historyLabels } from '@/core/modules/historyLabel'
import {
  CustomEffectCommandBase,
  requireCustomEffectItem,
  type CustomEffectTimelineOperations,
} from './CustomEffectCommandBase'

export class MoveCustomEffectTimelineItemCommand extends CustomEffectCommandBase {
  readonly historyLabel = historyLabels.moveTimelineItem()

  constructor(
    private readonly itemId: string,
    private readonly oldRange: UnifiedTimeRange,
    private readonly newRange: UnifiedTimeRange,
    private readonly oldTrackId: string,
    private readonly newTrackId: string,
    operations: CustomEffectTimelineOperations,
  ) {
    super(operations)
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
    range: UnifiedTimeRange,
    trackId: string,
  ): void {
    this.operations.setCustomEffectItemTimeRange(this.itemId, range)
    item.trackId = trackId
  }
}

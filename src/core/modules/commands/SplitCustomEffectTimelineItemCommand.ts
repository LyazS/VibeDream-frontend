import type { UnifiedTimeRange } from '@/core/types/timeRange'
import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { cloneCustomEffectTimelineItem } from '@/core/custom-effects/timelineItem'
import { historyLabels } from '@/core/modules/historyLabel'
import {
  CustomEffectCommandBase,
  requireCustomEffectItem,
  type CustomEffectTimelineOperations,
} from './CustomEffectCommandBase'
import { HistoryPreconditionError } from './HistoryPreconditionError'

export class SplitCustomEffectTimelineItemCommand extends CustomEffectCommandBase {
  readonly historyLabel = historyLabels.splitTimelineItem()

  constructor(
    private readonly leftItemId: string,
    private readonly leftBefore: CustomEffectTimelineItemData,
    private readonly leftAfter: UnifiedTimeRange,
    private readonly rightItem: CustomEffectTimelineItemData,
    operations: CustomEffectTimelineOperations,
  ) {
    super(operations)
  }

  async execute(): Promise<void> {
    const left = requireCustomEffectItem(this.operations, this.leftItemId, '分割')
    if (this.operations.getCustomEffectItem(this.rightItem.id)) {
      throw new HistoryPreconditionError('分割后的自定义效果项已存在')
    }
    this.operations.setCustomEffectItemTimeRange(this.leftItemId, this.leftAfter)
    await this.operations.addCustomEffectItem(cloneCustomEffectTimelineItem(this.rightItem))
    left.timelineStatus = 'loading'
  }

  async undo(): Promise<void> {
    requireCustomEffectItem(this.operations, this.leftItemId, '撤销分割')
    requireCustomEffectItem(this.operations, this.rightItem.id, '撤销分割')
    await this.operations.removeCustomEffectItem(this.rightItem.id)
    const restored = cloneCustomEffectTimelineItem(this.leftBefore)
    this.operations.setCustomEffectItemTimeRange(this.leftItemId, restored.timeRange)
    const current = requireCustomEffectItem(this.operations, this.leftItemId, '撤销分割')
    current.timelineStatus = restored.timelineStatus
    current.effectParams = restored.effectParams
  }
}

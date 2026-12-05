import type { CustomEffectTimelineItemData } from '@/core/custom-effects/types'
import { cloneCustomEffectTimelineItem } from '@/core/custom-effects/timelineItem'
import { historyLabels } from '@/core/modules/historyLabel'
import {
  CustomEffectCommandBase,
  requireCustomEffectItem,
  type CustomEffectTimelineOperations,
} from './CustomEffectCommandBase'
import { HistoryPreconditionError } from './HistoryPreconditionError'

export class AddCustomEffectTimelineItemCommand extends CustomEffectCommandBase {
  readonly historyLabel = historyLabels.addTimelineItem()

  constructor(
    private readonly item: CustomEffectTimelineItemData,
    operations: CustomEffectTimelineOperations,
  ) {
    super(operations)
  }

  async execute(): Promise<void> {
    if (this.operations.getCustomEffectItem(this.item.id)) {
      throw new HistoryPreconditionError('自定义效果项已存在，无法重复添加')
    }
    await this.operations.addCustomEffectItem(cloneCustomEffectTimelineItem(this.item))
  }

  async undo(): Promise<void> {
    requireCustomEffectItem(this.operations, this.item.id, '撤销添加')
    await this.operations.removeCustomEffectItem(this.item.id)
  }
}

import { cloneDeep } from 'lodash'
import { historyLabels } from '@/core/modules/historyLabel'
import {
  CustomEffectCommandBase,
  requireCustomEffectItem,
  type CustomEffectTimelineOperations,
} from './CustomEffectCommandBase'

/** 修改单个自定义效果项的参数，支持撤销/重做。 */
export class SetCustomEffectParamsCommand extends CustomEffectCommandBase {
  readonly historyLabel = historyLabels.updateProperties()

  constructor(
    private readonly itemId: string,
    private readonly before: Record<string, unknown>,
    private readonly after: Record<string, unknown>,
    operations: CustomEffectTimelineOperations,
  ) {
    super(operations)
    this.before = cloneDeep(before)
    this.after = cloneDeep(after)
  }

  async execute(): Promise<void> {
    const item = requireCustomEffectItem(this.operations, this.itemId, '修改参数')
    this.operations.setCustomEffectItemParams(this.itemId, this.after)
    item.runtime.error = undefined
  }

  async undo(): Promise<void> {
    const item = requireCustomEffectItem(this.operations, this.itemId, '撤销参数修改')
    this.operations.setCustomEffectItemParams(this.itemId, this.before)
    item.runtime.error = undefined
  }
}

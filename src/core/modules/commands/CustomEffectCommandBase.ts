import { isEqual } from 'lodash'
import type { Ref } from 'vue'
import { generateCommandId } from '@/core/utils/idGenerator'
import type {
  CustomEffectTimeRange,
  CustomEffectTimelineItemData,
} from '@/core/custom-effects/types'
import { HistoryPreconditionError } from './HistoryPreconditionError'
import type { SimpleCommand } from './types'
import type { HistoryLabel } from '@/core/modules/historyLabel'

/** 自定义效果命令依赖的时间轴操作。 */
export interface CustomEffectTimelineOperations {
  customEffectItems: Ref<CustomEffectTimelineItemData[]>
  addCustomEffectItem(item: CustomEffectTimelineItemData): Promise<void>
  removeCustomEffectItem(itemId: string): Promise<void>
  getCustomEffectItem(itemId: string): CustomEffectTimelineItemData | undefined
  setCustomEffectItemTimeRange(itemId: string, timeRange: CustomEffectTimeRange): void
  setCustomEffectItemParams(itemId: string, params: Record<string, unknown> | undefined): void
}

/** 自定义效果命令的公共基类。 */
export abstract class CustomEffectCommandBase implements SimpleCommand {
  readonly id: string = generateCommandId()
  abstract readonly historyLabel: HistoryLabel
  private disposed = false

  constructor(protected readonly operations: CustomEffectTimelineOperations) {}

  abstract execute(): Promise<void>
  abstract undo(): Promise<void>

  get isDisposed(): boolean {
    return this.disposed
  }

  dispose(): void {
    this.disposed = true
  }
}

export function requireCustomEffectItem(
  operations: CustomEffectTimelineOperations,
  itemId: string,
  action: string,
): CustomEffectTimelineItemData {
  const item = operations.getCustomEffectItem(itemId)
  if (!item) {
    throw new HistoryPreconditionError(`自定义效果项不存在，无法${action}`)
  }
  return item
}

/** 参数只允许标量值，按引用比较即可。 */
export function areCustomEffectParamsEqual(
  left: Record<string, unknown> | undefined,
  right: Record<string, unknown> | undefined,
): boolean {
  const leftKeys = Object.keys(left ?? {})
  const rightKeys = Object.keys(right ?? {})
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(
    (key) => Object.hasOwn(right ?? {}, key) && isEqual(left?.[key], right?.[key]),
  )
}

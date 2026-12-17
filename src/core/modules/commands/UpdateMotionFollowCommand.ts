import { cloneDeep } from 'lodash'
import { historyLabels } from '@/core/modules/historyLabel'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { wouldCreateMotionCycle, type MotionFollow } from '@/core/tracking/motionFollow'
import { generateCommandId } from '@/core/utils/idGenerator'
import type { SimpleCommand } from './types'

export class UpdateMotionFollowCommand implements SimpleCommand {
  readonly id = generateCommandId()
  readonly historyLabel = historyLabels.updateClipProperties()
  private readonly before: MotionFollow | undefined
  private readonly after: MotionFollow
  isDisposed = false

  constructor(
    private readonly itemId: string,
    before: MotionFollow | undefined,
    after: MotionFollow,
    private readonly timeline: { getTimelineItem(id: string): UnifiedTimelineItemData | undefined },
  ) {
    this.before = cloneDeep(before)
    this.after = cloneDeep(after)
  }

  async execute() {
    this.apply(this.after)
  }

  async undo() {
    this.apply(this.before)
  }

  private apply(value: MotionFollow | undefined) {
    const item = this.timeline.getTimelineItem(this.itemId)
    if (!item) throw new Error('时间轴项目不存在: ' + this.itemId)
    if (
      value?.source &&
      wouldCreateMotionCycle(item.id, value.source.clipId, this.timeline.getTimelineItem)
    ) {
      throw new Error('跟踪来源存在循环引用：' + item.id)
    }
    // Asset edits are outside clip history. Restore the reference even if its track was deleted.
    item.motionFollow = cloneDeep(value)
    item.runtime.motion = undefined
  }

  dispose() {
    this.isDisposed = true
  }
}

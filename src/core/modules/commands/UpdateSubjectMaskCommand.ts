import { cloneDeep } from 'lodash'
import { historyLabels } from '@/core/modules/historyLabel'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { SubjectMaskBinding } from '@/core/segmentation/binding'
import { generateCommandId } from '@/core/utils/idGenerator'
import type { SimpleCommand } from './types'

export class UpdateSubjectMaskCommand implements SimpleCommand {
  readonly id = generateCommandId()
  readonly historyLabel = historyLabels.updateClipProperties()
  private readonly before: SubjectMaskBinding | undefined
  private readonly after: SubjectMaskBinding | undefined
  isDisposed = false

  constructor(
    private readonly itemId: string,
    before: SubjectMaskBinding | undefined,
    after: SubjectMaskBinding | undefined,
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

  private apply(value: SubjectMaskBinding | undefined) {
    const item = this.timeline.getTimelineItem(this.itemId)
    if (!item) throw new Error('时间轴项目不存在: ' + this.itemId)
    item.subjectMask = cloneDeep(value)
    item.runtime.maskError = undefined
  }

  dispose() {
    this.isDisposed = true
  }
}

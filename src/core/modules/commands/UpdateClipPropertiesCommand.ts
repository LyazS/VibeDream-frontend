import { cloneDeep } from 'lodash'
import { generateCommandId } from '@/core/utils/idGenerator'
import type { SimpleCommand } from './types'
import type { ClipPropertyChange } from '@/core/property-system'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { TimelineItemMutations } from '@/core/timelineitem/mutations'

export class UpdateClipPropertiesCommand implements SimpleCommand {
  readonly id = generateCommandId()
  readonly historyLabel: ClipPropertyChange['historyLabel']
  private before?: UnifiedTimelineItemData['baseRenderConfig']
  private _isDisposed = false

  constructor(
    private readonly change: ClipPropertyChange,
    private readonly timeline: { getTimelineItem(id: string): UnifiedTimelineItemData | undefined },
  ) {
    this.historyLabel = change.historyLabel
  }

  private getItem() {
    const item = this.timeline.getTimelineItem(this.change.timelineItemId)
    if (!item) throw new Error('找不到时间轴片段 ' + this.change.timelineItemId)
    return item
  }

  async execute(): Promise<void> {
    const item = this.getItem()
    this.before = cloneDeep(item.baseRenderConfig)
    const { visual, audio } = this.change
    if (visual) TimelineItemMutations.patchBaseVisualConfig(item, visual)
    if (audio) TimelineItemMutations.patchBaseAudioConfig(item, audio)
  }

  async undo(): Promise<void> {
    if (this.before) this.getItem().baseRenderConfig = cloneDeep(this.before)
  }

  get isDisposed() {
    return this._isDisposed
  }

  dispose(): void {
    this.before = undefined
    this._isDisposed = true
  }
}

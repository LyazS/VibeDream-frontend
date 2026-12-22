import type { AudioPropPatch, VisualPropPatch } from '@/core/timelineitem/model/timelineItem'
import type { HistoryLabel } from '@/core/modules/historyLabel'

export * from './catalog'

/** 一次编辑可以同时修改同一片段的多个属性，共用一条撤销记录。 */
export interface ClipPropertyChange {
  timelineItemId: string
  historyLabel: HistoryLabel
  visual?: VisualPropPatch
  audio?: AudioPropPatch
}

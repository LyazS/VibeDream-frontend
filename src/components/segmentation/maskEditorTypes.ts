import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { SubjectMask } from '@/core/segmentation/mask'
import type { MaskPass } from '@/core/segmentation/direction'
import type { MaskWriteProgress } from '@/core/segmentation/codec'
import type { MaskModelProgress, Model } from '@/core/segmentation/inference'

export interface MaskEditorProps {
  asset: UnifiedMediaItemData
  clip: UnifiedTimelineItemData
  original?: SubjectMask
  references: number
  initial: number
}

export interface ModelOption {
  value: Model
  label: string
}

export type SelectionTool = 'keep' | 'exclude' | 'box'

export interface MaskWorkflow {
  loading?: MaskModelProgress
  write?: MaskWriteProgress
  passes: MaskPass[]
  passIndex: number
  readFrames: number
  generated: number
  fallback: boolean
  saveMode: 'merge' | 'publish' | 'rename'
}

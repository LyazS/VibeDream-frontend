import { assetPersistenceService } from '@/core/asset/persistence'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { SubjectMask } from './mask'
import { openSubjectMask } from './storage'

// 普通片段不加载文件系统和蒙版编解码模块。
export function openReader(asset: UnifiedMediaItemData, mask: SubjectMask, signal: AbortSignal) {
  return openSubjectMask(assetPersistenceService.contextForAsset(asset), asset.id, mask, signal)
}

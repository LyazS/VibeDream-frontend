import { assetPersistenceService, type AssetPersistenceContext } from '@/core/asset/persistence'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { ReportMaskWrite } from './codec'
import type { SubjectMask } from './mask'
import { mergeMaskDraft, openSubjectMask, writeSubjectMask, type MaskDraft } from './storage'

/** 将一段连续的推理结果保存到素材，不修改片段。仅改名或删除直接提交元数据。 */
export async function saveMaskRange(
  asset: UnifiedMediaItemData,
  context: AssetPersistenceContext,
  previous: SubjectMask | undefined,
  patch: MaskDraft,
  signal?: AbortSignal,
  report?: ReportMaskWrite,
) {
  const source = asset.source
  const mediaType = asset.mediaType
  const id = asset.id
  const guarded = {
    ...context,
    assertActive() {
      signal?.throwIfAborted()
      context.assertActive()
      if (asset.source !== source || asset.mediaType !== mediaType || asset.id !== id)
        throw new Error('素材已变化')
    },
  }
  guarded.assertActive()
  if (mediaType !== 'video' && mediaType !== 'image') throw new Error('仅图片和视频支持主体蒙版')
  if (mediaType === 'image' && (patch.startFrame !== 0 || patch.endFrame !== 1))
    throw new Error('图片蒙版只能包含第 0 帧')
  if (previous && (previous.id !== patch.id || previous.type !== patch.type))
    throw new Error('主体蒙版不匹配')

  const partial =
    previous && (patch.startFrame > previous.startFrame || patch.endFrame < previous.endFrame)
  const reader = partial ? await openSubjectMask(guarded, id, previous, signal) : undefined
  try {
    const draft = reader && previous ? mergeMaskDraft(previous, reader, patch, signal) : patch
    const next = await writeSubjectMask(guarded, id, draft, signal, undefined, report)
    report?.({ stage: 'commit' })
    await assetPersistenceService.commitSubjectMask(asset, guarded, previous, next)
    return next
  } finally {
    await reader?.dispose()
  }
}

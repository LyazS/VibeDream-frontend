import {
  DataSourceProcessor,
  type PreparedMediaFile,
} from '@/core/datasource/core/BaseDataSourceProcessor'
import { assetPersistenceService } from '@/core/asset/persistence'
import { disposeBunnyObjects } from '@/core/bunnyUtils/BunnyProcessor'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import { setLinkedMediaIssue } from './LinkedMediaReader'

export class LinkedFileProcessor extends DataSourceProcessor {
  getProcessorType() {
    return 'linked-file'
  }

  async prepareMediaFileForDag(
    media: UnifiedMediaItemData,
    signal?: AbortSignal,
  ): Promise<PreparedMediaFile> {
    signal?.throwIfAborted()
    const source = media.source
    if (source.type !== 'linked-file') throw new Error('素材不是链接来源')
    assetPersistenceService.assertAssetActive(media)
    this.transitionMediaStatus(media, 'asyncprocessing')
    // 只取走本次任务已核验的文件，不能在等待后清掉重授权刚交付的新文件。
    const { checkedFile } = source
    const handleId = source.record?.handleId
    delete source.checkedFile
    try {
      const file = checkedFile ?? (await assetPersistenceService.loadMediaFile(media, { signal }))
      signal?.throwIfAborted()
      assetPersistenceService.assertAssetActive(media)
      if (media.source.type !== 'linked-file') throw new Error('图片已转为工程文件')
      media.source.progress = 100
      return { file, mediaType: null }
    } catch (error) {
      signal?.throwIfAborted()
      if (
        media.mediaStatus === 'asyncprocessing' &&
        media.source.type === 'linked-file' &&
        !media.source.checkedFile
      )
        setLinkedMediaIssue(media, error, handleId)
      throw error
    }
  }

  async decodePreparedMediaFileForDag(
    media: UnifiedMediaItemData,
    { file }: PreparedMediaFile,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted()
    if (media.source.type !== 'linked-file') throw new Error('图片已转为工程文件')
    const handleId = media.source.record?.handleId
    assetPersistenceService.assertAssetActive(media)
    this.transitionMediaStatus(media, 'decoding')
    const draft: UnifiedMediaItemData = { ...media, runtime: {} }
    try {
      const result = await this.bunnyProcessor.processMedia(draft, file, { signal })
      signal?.throwIfAborted()
      assetPersistenceService.assertAssetActive(media)
      if (!this.canPublishDecode(media, draft)) throw new Error('解码结果已失效')
      media.runtime.bunny = result.bunnyObjects
      media.duration = Number(result.durationN)
    } catch (error) {
      await disposeBunnyObjects(draft.runtime.bunny).catch(() => {})
      signal?.throwIfAborted()
      if (this.canPublishDecode(media, draft) && !media.source.checkedFile)
        setLinkedMediaIssue(media, error, handleId)
      throw error
    }
  }
}

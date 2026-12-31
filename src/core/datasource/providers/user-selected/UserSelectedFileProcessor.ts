/**
 * 用户选择文件 datasource 执行器。
 *
 * 负责本地文件校验、文件获取、解码和项目内持久化。
 */

import {
  DataSourceProcessor,
  type PreparedMediaFile,
} from '@/core/datasource/core/BaseDataSourceProcessor'
import { RuntimeStateActions } from '@/core/datasource/core/BaseDataSource'
import { DataSourceHelpers } from '@/core/datasource/core/DataSourceHelpers'
import type { UserSelectedFileSourceData } from '@/core/datasource/providers/user-selected/UserSelectedFileSource'
import { disposeBunnyObjects } from '@/core/bunnyUtils/BunnyProcessor'
import { takeInspectedBitmap } from '@/core/asset/files/probe'
import { assetPersistenceService } from '@/core/asset/persistence'
import { createAssetFileInput } from '@/core/asset/registry'
import { assetRegistry } from '@/core/asset/registryInstance'
import { getMediaFormatCategory } from '@/core/asset/definitions/mediaFormats'
import type { UnifiedMediaItemData, MediaType } from '@/core/mediaitem/types'

export class UserSelectedFileProcessor extends DataSourceProcessor {
  getProcessorType(): string {
    return 'user-selected'
  }

  async prepareMediaFileForDag(
    mediaItem: UnifiedMediaItemData,
    signal?: AbortSignal,
  ): Promise<PreparedMediaFile> {
    signal?.throwIfAborted()
    const source = mediaItem.source as UserSelectedFileSourceData

    let file: File | undefined
    try {
      source.importContext?.assertActive?.()
      this.transitionMediaStatus(mediaItem, 'asyncprocessing')
      RuntimeStateActions.startAcquisition(source)

      let mediaType: MediaType | null = null
      if (DataSourceHelpers.isUserCreate(source)) {
        if (!source.selectedFile) throw new Error('USER_CREATE 场景下 selectedFile 不能为 null')

        file = source.selectedFile
        console.log(`📁 [USER_CREATE] 使用用户选择的文件: ${file.name}`)
        source.selectedFile = null
        console.log(`🧹 [USER_CREATE] 已清除 selectedFile 引用`)

        const resolved = await assetRegistry.resolveAndValidateFile({
          ...createAssetFileInput(file, 'media'),
          signal,
        })
        if (resolved.family.family !== 'media') throw new Error('文件不是媒体格式')
        mediaType = getMediaFormatCategory(resolved.format.id) ?? null
        if (!mediaType) throw new Error('媒体格式缺少媒体分类')
      } else {
        console.info('[MediaIdentity] restore-source', {
          id: mediaItem.id,
          ext: mediaItem.ext,
          name: mediaItem.name,
        })
        file = await assetPersistenceService.loadMediaFile(mediaItem, { signal })
        console.log(`📂 [PROJECT_LOAD] 从项目加载文件: ${mediaItem.id}`)
      }

      signal?.throwIfAborted()
      source.importContext?.assertActive?.()
      RuntimeStateActions.completeAcquisition(mediaItem.source)
      return { file, mediaType }
    } catch (error) {
      if (file) takeInspectedBitmap(file)?.close()
      signal?.throwIfAborted()
      if (mediaItem.mediaStatus !== 'asyncprocessing') throw error
      const errorMessage = error instanceof Error ? error.message : '文件处理失败'
      RuntimeStateActions.setError(mediaItem.source, errorMessage)
      this.transitionMediaStatus(mediaItem, 'error')
      throw error
    }
  }

  async decodePreparedMediaFileForDag(
    mediaItem: UnifiedMediaItemData,
    { file, mediaType }: PreparedMediaFile,
    signal?: AbortSignal,
  ): Promise<void> {
    const source = mediaItem.source as UserSelectedFileSourceData
    const context = source.importContext ?? assetPersistenceService.contextForAsset(mediaItem)
    const check = () => {
      signal?.throwIfAborted()
      source.importContext?.assertActive?.()
      assetPersistenceService.assertAssetActive(mediaItem)
    }

    // 缩略图生成期间解码器会暂存到 runtime。仅在就绪且持久化成功后交给真实素材。
    const draft: UnifiedMediaItemData = {
      ...mediaItem,
      mediaType: mediaType ?? mediaItem.mediaType,
      runtime: {},
    }
    try {
      check()
      this.transitionMediaStatus(mediaItem, 'decoding')
      const result = await this.bunnyProcessor.processMedia(draft, file, { signal })
      check()
      if (!this.canPublishDecode(mediaItem, draft)) throw new Error('解码结果已失效')
      mediaItem.mediaType = draft.mediaType
      mediaItem.duration = Number(result.durationN)

      if (DataSourceHelpers.isUserCreate(source)) {
        if (source.contentPersisted) {
          const saved = await assetPersistenceService.saveMeta(mediaItem, {
            ...context,
            signal: signal ?? context.signal,
          })
          if (!saved) throw new Error('保存 Meta 文件失败')
        } else {
          // 一旦进入正文与 Meta 联合提交，等待实际写入或回滚完成。
          const saveResult = await assetPersistenceService.saveMediaToProject(
            mediaItem,
            file,
            context,
          )
          if (!saveResult.success) throw new Error(saveResult.error || '保存失败')
        }
        check()
      }
      mediaItem.runtime.bunny = result.bunnyObjects
    } catch (error) {
      await disposeBunnyObjects(draft.runtime.bunny).catch(() => {})
      signal?.throwIfAborted()
      if (!this.canPublishDecode(mediaItem, draft)) throw error
      this.transitionMediaStatus(mediaItem, 'error')
      mediaItem.source.errorMessage = error instanceof Error ? error.message : '处理失败'
      throw error
    }
  }
}

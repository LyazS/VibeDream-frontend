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
import { assetPersistenceService } from '@/core/asset/persistence'
import { createAssetFileInput } from '@/core/asset/registry'
import { assetRegistry } from '@/core/asset/registryInstance'
import { getMediaFormatCategory } from '@/core/asset/definitions/mediaFormats'
import type { UnifiedMediaItemData, MediaType } from '@/core/mediaitem/types'

export class UserSelectedFileProcessor extends DataSourceProcessor {
  getProcessorType(): string {
    return 'user-selected'
  }

  async processTaskDirectly(mediaItem: UnifiedMediaItemData): Promise<void> {
    try {
      console.log(`🚀 [UserSelectedFileProcessor] 开始处理媒体项目: ${mediaItem.name}`)
      const preparedFile = await this.prepareMediaFileForDag(mediaItem)
      await this.decodePreparedMediaFileForDag(mediaItem, preparedFile)
      console.log(`✅ [UserSelectedFileProcessor] 媒体项目处理完成: ${mediaItem.name}`)
    } catch (error) {
      console.error(`❌ [UserSelectedFileProcessor] 媒体项目处理失败: ${mediaItem.name}`, error)
      this.transitionMediaStatus(mediaItem, 'error')
      mediaItem.source.errorMessage = error instanceof Error ? error.message : '处理失败'
      throw error
    }
  }

  async prepareMediaFileForDag(mediaItem: UnifiedMediaItemData): Promise<PreparedMediaFile> {
    const source = mediaItem.source as UserSelectedFileSourceData

    try {
      source.importContext?.assertActive?.()
      this.transitionMediaStatus(mediaItem, 'asyncprocessing')
      RuntimeStateActions.startAcquisition(source)

      let file: File
      let mediaType: MediaType | null = null
      if (DataSourceHelpers.isUserCreate(source)) {
        if (!source.selectedFile) throw new Error('USER_CREATE 场景下 selectedFile 不能为 null')

        file = source.selectedFile
        console.log(`📁 [USER_CREATE] 使用用户选择的文件: ${file.name}`)
        source.selectedFile = null
        console.log(`🧹 [USER_CREATE] 已清除 selectedFile 引用`)

        const resolved = await assetRegistry.resolveAndValidateFile(
          createAssetFileInput(file, 'media'),
        )
        if (resolved.family.family !== 'media') throw new Error('文件不是媒体格式')
        mediaType = getMediaFormatCategory(resolved.format.id) ?? null
        if (!mediaType) throw new Error('媒体格式缺少媒体分类')
      } else {
        console.info('[MediaIdentity] restore-source', {
          id: mediaItem.id,
          ext: mediaItem.ext,
          name: mediaItem.name,
        })
        file = await assetPersistenceService.loadMediaFile(mediaItem)
        console.log(`📂 [PROJECT_LOAD] 从项目加载文件: ${mediaItem.id}`)
      }

      await RuntimeStateActions.completeAcquisition(source)
      source.importContext?.assertActive?.()
      return { file, mediaType }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : '文件处理失败'
      RuntimeStateActions.setError(source, errorMessage)
      this.transitionMediaStatus(mediaItem, 'error')
      throw error
    }
  }

  async decodePreparedMediaFileForDag(
    mediaItem: UnifiedMediaItemData,
    preparedFile: PreparedMediaFile,
  ): Promise<void> {
    const source = mediaItem.source as UserSelectedFileSourceData
    const context = source.importContext ?? assetPersistenceService.contextForAsset(mediaItem)

    try {
      context.assertActive()
      assetPersistenceService.assertAssetActive(mediaItem)
      const { file, mediaType } = preparedFile
      if (mediaType !== null) mediaItem.mediaType = mediaType

      this.transitionMediaStatus(mediaItem, 'decoding')
      const bunnyResult = await this.bunnyProcessor.processMedia(mediaItem, file)
      context.assertActive()
      assetPersistenceService.assertAssetActive(mediaItem)

      mediaItem.runtime.bunny = bunnyResult.bunnyObjects
      mediaItem.duration = Number(bunnyResult.durationN)
      console.log(`🔧 [UserSelectedFileProcessor] 元数据设置完成: ${mediaItem.name}`)

      if (DataSourceHelpers.isUserCreate(source)) {
        if (source.contentPersisted) {
          const saved = await assetPersistenceService.saveMeta(mediaItem, context)
          context.assertActive()
          if (!saved) throw new Error('保存 Meta 文件失败')
          console.log(`💾 [IMPORT] 媒体元数据保存成功: ${mediaItem.name}`)
        } else {
          const saveResult = await assetPersistenceService.saveMediaToProject(mediaItem, file, context)
          context.assertActive()
          if (!saveResult.success) throw new Error(saveResult.error || '保存失败')
          console.log(`💾 [USER_CREATE] 媒体和Meta文件保存成功: ${mediaItem.name}`)
        }
      } else {
        console.log(`⏭️ [PROJECT_LOAD] 跳过文件保存: ${mediaItem.name}`)
      }
    } catch (error) {
      console.error(`❌ [UserSelectedFileProcessor] 媒体项目解码失败: ${mediaItem.name}`, error)
      this.transitionMediaStatus(mediaItem, 'error')
      mediaItem.source.errorMessage = error instanceof Error ? error.message : '处理失败'
      throw error
    }
  }
}

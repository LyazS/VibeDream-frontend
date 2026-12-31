/**
 * 数据源处理器基类。
 *
 * 当前职责是承载各类 datasource 的共享执行能力，并向 Resource DAG 暴露统一接口。
 */

import type { UnifiedMediaItemData, MediaStatus, MediaType } from '@/core/mediaitem/types'
import { MediaStatusManager } from '@/core/datasource/services/MediaStatusService'
import { BunnyProcessor } from '@/core/bunnyUtils/BunnyProcessor'
import { takeInspectedBitmap } from '@/core/asset/files/probe'

export interface PreparedMediaFile {
  file: File
  mediaType: MediaType | null
}

// ==================== 数据源处理器基础抽象类 ====================

/**
 * 数据源处理器抽象基类。
 */
export abstract class DataSourceProcessor {
  // 服务实例
  protected mediaStatusManager: MediaStatusManager = new MediaStatusManager()
  protected bunnyProcessor: BunnyProcessor = new BunnyProcessor()

  // ==================== 公共接口 ====================

  async processTaskDirectly(media: UnifiedMediaItemData, signal?: AbortSignal): Promise<void> {
    const prepared = await this.prepareMediaFileForDag(media, signal)
    try {
      await this.decodePreparedMediaFileForDag(media, prepared, signal)
    } finally {
      takeInspectedBitmap(prepared.file)?.close()
    }
  }

  abstract prepareMediaFileForDag(
    media: UnifiedMediaItemData,
    signal?: AbortSignal,
  ): Promise<PreparedMediaFile>

  abstract decodePreparedMediaFileForDag(
    media: UnifiedMediaItemData,
    prepared: PreparedMediaFile,
    signal?: AbortSignal,
  ): Promise<void>

  abstract getProcessorType(): string

  protected canPublishDecode(media: UnifiedMediaItemData, draft: UnifiedMediaItemData) {
    // 只有可编辑的 SVG 会在提交正文时更新 content。重新授权或重建解码器不改变正文。
    return (
      media.mediaStatus === 'decoding' &&
      (media.format !== 'media.svg' || media.content === draft.content)
    )
  }

  // ==================== 新增统一状态机方法 ====================

  /**
   * 统一状态机转换方法
   * @param mediaItem 媒体项目
   * @param status 目标状态
   */
  protected transitionMediaStatus(mediaItem: UnifiedMediaItemData, status: MediaStatus): void {
    // 避免重复转换到相同状态
    if (mediaItem.mediaStatus === status) {
      console.log(
        `🔄 [${this.getProcessorType()}] 媒体状态已经是 ${status}，跳过转换: ${mediaItem.name}`,
      )
      return
    }

    this.mediaStatusManager.transitionTo(mediaItem, status, { processor: this.getProcessorType() })
  }
}

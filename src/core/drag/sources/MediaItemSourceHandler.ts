/**
 * 素材项目拖拽源处理器
 */

import type {
  DragSourceHandler,
  DragSourceType,
  AssetDragParams,
  MediaItemDragData,
  DragSourceParams,
  UnifiedDragData,
} from '@/core/types/drag'
import { DragSourceType as SourceType } from '@/core/types/drag'
import type { AssetModule } from '@/core/modules/AssetModule'
import type { UnifiedDirectoryModule } from '@/core/modules/UnifiedDirectoryModule'
import { isMediaAsset } from '@/core/asset/types'

export class MediaItemSourceHandler implements DragSourceHandler {
  readonly sourceType: DragSourceType = SourceType.ASSET

  constructor(
    private assetModule: AssetModule,
    private directoryModule: UnifiedDirectoryModule,
  ) {}

  createDragData(
    element: HTMLElement,
    event: DragEvent,
    params: DragSourceParams,
  ): UnifiedDragData {
    const assetParams = params as AssetDragParams
    const assetId = assetParams.assetId
    const selectedAssetIds =
      'selectedAssetIds' in assetParams ? assetParams.selectedAssetIds : undefined

    const asset = this.assetModule.getAsset(assetId)

    if (!asset) {
      throw new Error(`Asset not found: ${assetId}`)
    }

    // 从 directoryModule 获取当前文件夹信息
    const sourceFolderId = this.directoryModule.currentDir.value?.id

    const dragData: MediaItemDragData = {
      sourceType: SourceType.ASSET,
      timestamp: Date.now(),
      assetIds: selectedAssetIds || [assetId],
      assetId,
      name: asset.name,
      assetKind: asset.assetKind,
      sourceFolderId,
      ...(isMediaAsset(asset) ? { duration: asset.duration || 0, mediaType: asset.mediaType } : {}),
    }

    console.log(`📦 [MediaItemSourceHandler] 创建拖拽数据:`, dragData)

    return dragData
  }
}

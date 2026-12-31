import { abortable } from '@/core/utils/abortable'
import type { useUnifiedStore } from '@/core/unifiedStore'
import { assetPersistenceService, type CommitGuard } from '@/core/asset/persistence'
import { takeInspectedBitmap } from '@/core/asset/files/probe'
import { isMediaAsset } from '@/core/asset/types'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'

export interface MediaFileImportOptions extends Pick<CommitGuard, 'lock'> {
  /** Agent 必须等待就绪，手动导入默认在登记后返回，由后台完成处理。 */
  waitUntilReady?: boolean
  /** 暂存视频在脚本退出时回收，解码须从已提交的工程文件读取。 */
  readPersisted?: boolean
  nameConflict?: 'copy' | 'error'
  beforeCommit?: (name: string) => void
  projectId?: string
  signal?: AbortSignal
  isCurrent?: () => boolean
  onRegistered?: (asset: UnifiedMediaItemData) => void
  onBackgroundError?: (error: unknown) => void
}

export class MediaFileImportError extends Error {
  constructor(
    readonly toolCode: 'directory_not_found' | 'context_expired' | 'import_failed',
    message: string,
  ) {
    super(message)
    this.name = 'MediaFileImportError'
  }
}

type MediaImportStore = Pick<
  ReturnType<typeof useUnifiedStore>,
  | 'projectId'
  | 'directories'
  | 'getDirectory'
  | 'getSiblingItemNames'
  | 'addAsset'
  | 'getMediaItem'
  | 'removeAssetInLock'
  | 'ensureMediaReady'
>

/** 手动导入与 Agent 共用的数据源创建、目录登记、解码和持久化入口。 */
export function createMediaFileImportService(store: MediaImportStore) {
  async function importFile(
    file: File,
    targetDirectoryId?: string,
    options: MediaFileImportOptions = {},
  ): Promise<UnifiedMediaItemData> {
    const projectId = options.projectId ?? store.projectId
    const context = assetPersistenceService.captureContext()
    const assertOwner = () => {
      context.assertActive()
      if (
        !projectId ||
        store.projectId !== projectId ||
        assetPersistenceService.currentProjectId !== projectId
      ) {
        throw new MediaFileImportError('context_expired', '导入所属账户或工程已变化。')
      }
    }
    const assertCurrent = () => {
      options.signal?.throwIfAborted()
      assertOwner()
      if (options.isCurrent && !options.isCurrent())
        throw new MediaFileImportError('context_expired', '导入所属账户或工程已变化。')
    }
    let mediaItem: UnifiedMediaItemData
    try {
      assertCurrent()
      const directoryId =
        targetDirectoryId ??
        [...store.directories.values()].find((dir) => dir.parentId === null)?.id
      if (!directoryId || !store.getDirectory(directoryId)) {
        throw new MediaFileImportError('directory_not_found', '目标素材目录不存在。')
      }

      const imported = await assetPersistenceService.importFile({
        file,
        lock: options.lock,
        targetDirectoryId: directoryId,
        familyHint: 'media',
        projectId,
        signal: options.signal,
        nameConflict: options.nameConflict,
        beforeCommit: (name) => {
          assertCurrent()
          options.beforeCommit?.(name)
        },
      })
      if (!isMediaAsset(imported)) throw new Error('导入文件不是媒体资产')
      mediaItem = imported
      // 已提交的素材由媒体服务接管，脚本只能解除自己的订阅。
      assertOwner()
      if (store.getMediaItem(mediaItem.id) !== mediaItem) {
        throw new Error('资产已登记但未进入媒体集合')
      }
      if (mediaItem.source.type !== 'user-selected') {
        throw new Error('媒体数据源类型无效')
      }
      mediaItem.source.selectedFile = file
      mediaItem.source.contentPersisted = true
      mediaItem.source.importContext = {
        ...context,
        projectId,
        assertActive: () => {
          assertOwner()
          if (store.getMediaItem(mediaItem.id) !== mediaItem) {
            throw new MediaFileImportError('import_failed', '导入中的素材已被删除。')
          }
        },
      }
    } catch (error) {
      takeInspectedBitmap(file)?.close()
      options.signal?.throwIfAborted()
      if (error instanceof MediaFileImportError || options.nameConflict) throw error
      throw new MediaFileImportError(
        'import_failed',
        error instanceof Error ? error.message : '媒体导入失败',
      )
    }

    const ready = (async () => {
      try {
        assertOwner()
        if (options.readPersisted && mediaItem.source.type === 'user-selected') {
          const persisted = await assetPersistenceService.loadMediaFile(mediaItem, { context })
          mediaItem.source.importContext?.assertActive?.()
          mediaItem.source.selectedFile = persisted
        }
        await store.ensureMediaReady(mediaItem.id)
        assertOwner()
        if (mediaItem.mediaStatus !== 'ready' || !mediaItem.runtime.bunny) {
          throw new MediaFileImportError('import_failed', '素材解码或保存未完成。')
        }
        return mediaItem
      } catch (error) {
        mediaItem.mediaStatus =
          error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'error'
        mediaItem.source.errorMessage = error instanceof Error ? error.message : String(error)
        throw error
      } finally {
        takeInspectedBitmap(file)?.close()
        if (mediaItem.source.type === 'user-selected') {
          mediaItem.source.selectedFile = null
          delete mediaItem.source.importContext
          delete mediaItem.source.contentPersisted
        }
      }
    })()

    options.onRegistered?.(mediaItem)
    if (options.waitUntilReady) return await abortable(ready, options.signal)
    void ready.catch((error) => {
      if (options.onBackgroundError) options.onBackgroundError(error)
      else console.error('[MediaImport] 素材导入失败', error)
    })
    return mediaItem
  }

  return { importFile }
}

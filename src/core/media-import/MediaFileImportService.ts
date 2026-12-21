import type { useUnifiedStore } from '@/core/unifiedStore'
import { assetPersistenceService, type CommitGuard } from '@/core/asset/persistence'
import { isMediaAsset } from '@/core/asset/types'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'

export interface MediaFileImportOptions extends Pick<CommitGuard, 'lock'> {
  /** Agent 必须等待就绪，手动导入默认在登记后返回，由后台完成处理。 */
  waitUntilReady?: boolean
  nameConflict?: 'copy' | 'error'
  beforeCommit?: (name: string) => void
  /** 批量导入器预先分配的名称，仍会在登记前再次检查当前目录。 */
  allocatedName?: string
  projectId?: string
  signal?: AbortSignal
  isCurrent?: () => boolean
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
    const assertCurrent = () => {
      options.signal?.throwIfAborted()
      context.assertActive()
      if (
        !projectId ||
        store.projectId !== projectId ||
        assetPersistenceService.currentProjectId !== projectId ||
        (options.isCurrent && !options.isCurrent())
      ) {
        throw new MediaFileImportError('context_expired', '导入所属账户或工程已变化。')
      }
    }
    assertCurrent()
    const directoryId =
      targetDirectoryId ?? [...store.directories.values()].find((dir) => dir.parentId === null)?.id
    if (!directoryId || !store.getDirectory(directoryId)) {
      throw new MediaFileImportError('directory_not_found', '目标素材目录不存在。')
    }

    let mediaItem: UnifiedMediaItemData
    try {
      const imported = await assetPersistenceService.importFile({
        file,
        lock: options.lock,
        targetDirectoryId: directoryId,
        familyHint: 'media',
        projectId,
        name: options.allocatedName ?? file.name,
        signal: options.signal,
        nameConflict: options.nameConflict,
        beforeCommit: () => {
          assertCurrent()
          if (options.nameConflict === 'error') options.beforeCommit?.(file.name)
        },
        validateName: options.nameConflict === 'copy' ? options.beforeCommit : undefined,
      })
      if (!isMediaAsset(imported)) throw new Error('导入文件不是媒体资产')
      mediaItem = imported
      assertCurrent()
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
          assertCurrent()
          if (store.getMediaItem(mediaItem.id) !== mediaItem) {
            throw new MediaFileImportError('import_failed', '导入中的素材已被删除。')
          }
        },
      }
    } catch (error) {
      if (error instanceof MediaFileImportError || options.nameConflict) throw error
      throw new MediaFileImportError(
        'import_failed',
        error instanceof Error ? error.message : '媒体导入失败',
      )
    }

    const ready = (async () => {
      try {
        assertCurrent()
        await store.ensureMediaReady(mediaItem.id)
        assertCurrent()
        if (mediaItem.mediaStatus !== 'ready' || !mediaItem.runtime.bunny) {
          throw new MediaFileImportError('import_failed', '素材解码或保存未完成。')
        }
        return mediaItem
      } catch (error) {
        mediaItem.mediaStatus =
          options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')
            ? 'cancelled'
            : 'error'
        mediaItem.source.errorMessage = error instanceof Error ? error.message : String(error)
        throw error
      } finally {
        if (mediaItem.source.type === 'user-selected') {
          mediaItem.source.selectedFile = null
          delete mediaItem.source.importContext
          delete mediaItem.source.contentPersisted
        }
      }
    })()

    if (options.waitUntilReady) return await ready
    void ready.catch((error) => {
      if (options.onBackgroundError) options.onBackgroundError(error)
      else console.error('[MediaImport] 素材导入失败', error)
    })
    return mediaItem
  }

  return { importFile }
}

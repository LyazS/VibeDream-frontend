import { abortable } from '@/core/utils/abortable'
import { BunnyProcessor, disposeBunnyObjects } from '@/core/bunnyUtils/BunnyProcessor'
import { createMediaFileImportService } from '@/core/media-import/MediaFileImportService'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import { useUnifiedStore } from '@/core/unifiedStore'
import { computeTextRevision } from '../contentRevision'
import { decodeTextFile } from '../definitions/textFormats'
import { assetPersistenceService, type CommitGuard } from '../persistence'
import { createAssetFileInput } from '../registry'
import { assetRegistry } from '../registryInstance'
import type { AssetContentContext, AssetFileInput } from '../types'
import { AssetFileError, storageErrorCode } from './errors'
import type { MissingLibraryLeaf } from './libraryFileView'
import { inspectMedia, takeInspectedBitmap } from './probe'

/** SVG 的工程正文是图片原件。只有源码操作受文本上限约束。 */
export async function readSvgSource(
  asset: UnifiedMediaItemData,
  maxBytes: number,
  signal?: AbortSignal,
) {
  if (asset.content.byteLength > maxBytes)
    throw new AssetFileError('content_too_large', 'SVG 源码超过 1 MiB 上限')
  const file = await assetPersistenceService.loadMediaFile(asset, { signal, verifyContent: true })
  if (file.size > maxBytes) throw new AssetFileError('content_too_large', 'SVG 源码超过 1 MiB 上限')
  const input = createAssetFileInput(file, 'media')
  input.signal = signal
  try {
    const content = await decodeTextFile(input)
    return { content, revision: await computeTextRevision(content, signal) }
  } catch (error) {
    signal?.throwIfAborted()
    throw new AssetFileError(
      'invalid_data',
      error instanceof Error ? error.message : 'SVG 读取失败',
    )
  }
}

/** 提交前先在独立的运行时解码，失败时仍可继续使用原来的图片和时间轴片段。 */
export async function writeSvgSource(
  target: MissingLibraryLeaf | UnifiedMediaItemData,
  content: string,
  context: AssetContentContext,
  guard: Required<Pick<CommitGuard, 'lock' | 'beforeCommit'>> &
    Pick<AssetFileInput, 'checkImageSize'>,
) {
  const store = useUnifiedStore()
  const file = new File([content], target.name, { type: 'image/svg+xml' })
  const input = createAssetFileInput(file, 'media')
  input.signal = context.signal
  input.checkImageSize = guard.checkImageSize
  let revision: string
  try {
    await abortable(assetRegistry.resolveAndValidateFile(input), context.signal).catch((error) => {
      guard.beforeCommit()
      if (error instanceof AssetFileError) throw error
      throw new AssetFileError(
        'invalid_data',
        error instanceof Error ? error.message : 'SVG 图片无效',
      )
    })
    revision = await computeTextRevision(content, context.signal)
    guard.beforeCommit()
  } catch (error) {
    takeInspectedBitmap(file)?.close()
    throw error
  }
  try {
    if ('parentDirectory' in target) {
      await createMediaFileImportService(store).importFile(file, target.parentDirectory.id, {
        ...guard,
        waitUntilReady: true,
        projectId: context.projectId,
        nameConflict: 'error',
        signal: context.signal,
      })
    } else {
      if (target.mediaStatus !== 'ready') await store.ensureMediaReady(target.id, context.signal)
      const info = await inspectMedia(input, 'svg', 'image')
      guard.beforeCommit()
      const staged: UnifiedMediaItemData = { ...target, runtime: {} }
      // 解码未结束时由异步任务释放；成功交接后才由本次保存负责回收。
      const decoding = new BunnyProcessor().processMedia(staged, file, { signal: context.signal })
      let received = false
      try {
        await abortable(decoding, context.signal)
        received = true
        guard.beforeCommit()
        await assetPersistenceService.saveContent(
          target,
          { kind: 'binary', value: file },
          {
            ...guard,
            signal: context.signal,
            svgInfo: info,
          },
        )
      } catch (error) {
        const release = () =>
          disposeBunnyObjects(staged.runtime.bunny).catch((cleanupError) =>
            console.warn('清理图片失败', cleanupError),
          )
        if (received) await release()
        else void decoding.then(release, release)
        throw error
      }
      await store.replaceImageRuntime(target, staged.runtime.bunny!)
    }
    return revision
  } catch (error) {
    if (error instanceof AssetFileError) throw error
    throw new AssetFileError(
      storageErrorCode(error),
      error instanceof Error ? error.message : '保存 SVG 失败',
    )
  } finally {
    // 新建由导入服务接管，覆盖时释放未被 staged 解码器取走的位图。
    if (!('parentDirectory' in target)) takeInspectedBitmap(file)?.close()
  }
}

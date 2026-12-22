/** import_asset 将用户图片附件导入资产库并返回文件路径。 */

import { useUnifiedStore } from '@/core/unifiedStore'
import { createMediaFileImportService } from '@/core/media-import/MediaFileImportService'
import { MediaItemQueries } from '@/core/mediaitem/queries'
import { AgentSessionStore } from '../runtime/AgentSessionStore'
import { AgentImageSourceError, readAgentImageSource } from '../services/agentImageService'
import type { ToolDefinition, ToolExecutionContext } from './types'
import { buildToolError, buildToolException, buildToolSuccess } from './utils/result'
import { buildLibraryToolFailure, LibraryToolError } from './libraryEditShared'
import { getAssetPath, resolveLibraryEntry } from './libraryFileView'
import { assertWritableLibraryPath } from '../skills/internalLibrary'

export async function executeImportAsset(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
) {
  const { attachmentId, targetDirPath } = args
  if (
    typeof attachmentId !== 'string' ||
    !attachmentId.trim() ||
    (targetDirPath !== undefined && (typeof targetDirPath !== 'string' || !targetDirPath.trim()))
  ) {
    return buildToolError(
      'import_asset',
      'invalid_arguments',
      'attachmentId 必须是非空字符串；targetDirPath 如有提供，也必须是非空字符串。',
    )
  }

  try {
    const store = useUnifiedStore()
    const assertCurrent = () => {
      context.signal.throwIfAborted()
      if (!context.isCurrent() || store.projectId !== context.projectId) {
        throw new LibraryToolError('workspace_changed', '附件导入的执行归属已失效。')
      }
    }
    assertCurrent()

    let targetDirectoryId: string | undefined
    if (targetDirPath !== undefined) {
      assertWritableLibraryPath(targetDirPath)
      const target = resolveLibraryEntry(targetDirPath as string)
      if (target.kind !== 'directory') {
        throw new LibraryToolError('directory_not_found', '导入目标须指向目录。', {
          path: target.path,
        })
      }
      targetDirectoryId = target.directory.id
    }

    // 读取执行所属会话的已提交用户引用，不能随 UI 当前选中的会话变化。
    const image = await new AgentSessionStore().readImage(
      { id: context.sessionId, userId: context.userId, projectId: context.projectId },
      attachmentId,
      { requireUserReference: true },
    )
    assertCurrent()
    if (!image || image.recordKind !== 'user_attachment') {
      return buildToolError(
        'import_asset',
        'attachment_not_found',
        '当前执行会话未引用这张用户图片附件。请使用该会话中图片的 attachmentId。',
      )
    }

    // 必须复制原图字节；有效的上传地址和运行时模型小图都不能替代原图。
    const original = await readAgentImageSource(image)
    assertCurrent()
    const file = new File([original], image.original.fileName, { type: image.original.mimeType })
    const media = await createMediaFileImportService(store).importFile(file, targetDirectoryId, {
      waitUntilReady: true,
      projectId: context.projectId,
      signal: context.signal,
      isCurrent: context.isCurrent,
    })
    assertCurrent()

    const size = MediaItemQueries.getOriginalSize(media)
    if (media.mediaType !== 'image' || !size) {
      return buildToolError('import_asset', 'persistence_failed', '未能完成原图解码。')
    }

    return buildToolSuccess('import_asset', {
      path: getAssetPath(media),
      mediaType: 'image',
      width: size.width,
      height: size.height,
    })
  } catch (error) {
    if (error instanceof LibraryToolError) {
      return buildLibraryToolFailure('import_asset', error)
    }
    if (context.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      return buildToolError('import_asset', 'cancelled', '附件导入已取消。')
    }
    if (error instanceof AgentImageSourceError && error.code === 'AGENT_IMAGE_SOURCE_MISSING') {
      return buildToolError('import_asset', 'file_missing', '工程中的附件原图已不存在。')
    }
    return buildToolException('import_asset', error)
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.importAttachment。 */
export const importAssetTool: ToolDefinition = {
  name: 'import_asset',
  execute: executeImportAsset,
} as ToolDefinition

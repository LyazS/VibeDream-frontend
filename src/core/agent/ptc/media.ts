import type { Pixels, createAssetFileService } from '@/core/asset/files'
import { resolveLibraryEntry } from '@/core/asset/files/libraryFileView'
import { pixelCount, rgba } from '@/core/asset/files/pixels'
import { useUnifiedStore } from '@/core/unifiedStore'
import { AgentSessionStore } from '../runtime/AgentSessionStore'
import { encodeAgentCanvas, readAgentImageSource } from '../services/agentImageService'
import { AGENT_MAX_IMAGE_EDGE } from '../constants/visual'
import { timelineVersion, mediaVersion, verifyTimelineVersion } from '../tools/viewVersion'
import type { ToolExecutionContext, ToolAttachmentRef } from '../tools/types'
import type { RunOutput } from './sdk.generated'
import { check, record, PtcError, type Request } from './protocol'

export async function original(context: ToolExecutionContext, id: string, verify: () => void) {
  const { sessionId, userId, projectId } = context
  verify()
  const image = await new AgentSessionStore().readImage({ id: sessionId, userId, projectId }, id, {
    requireUserReference: true,
  })
  verify()
  check(image?.recordKind === 'user_attachment', '当前会话未引用此图片', 'attachment_not_found')
  try {
    const bytes = await readAgentImageSource(image)
    verify()
    return new File([bytes], image.original.fileName, { type: image.original.mimeType })
  } catch {
    verify()
    throw new PtcError('content_missing', '用户附件原图已丢失')
  }
}
function copyImage(src: ImageBitmap | HTMLCanvasElement): Pixels {
  const { width, height } = src
  pixelCount(width, height)
  const canvas = new OffscreenCanvas(width, height)
  try {
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(src, 0, 0)
    return { width, height, layout: 'rgba8', data: ctx.getImageData(0, 0, width, height).data }
  } finally {
    canvas.width = canvas.height = 0
  }
}

export async function readVisual(
  req: Request,
  fs: ReturnType<typeof createAssetFileService>,
  context: ToolExecutionContext,
  verify: () => void,
) {
  const store = useUnifiedStore()
  const [src, at] = req.args
  const { signal } = context
  const timed = typeof at === 'number' && Number.isSafeInteger(at) && at >= 0
  try {
    if (req.timeline) {
      check(timed, '需要工程帧')
      check(at < store.totalDurationFrames, '工程帧越界', 'time_out_of_range')
      const { width, height } = store.videoResolution
      pixelCount(width, height)
      const origin = timelineVersion(store)
      const capture = store.createTimelineFrameCaptureSession({
        signal,
        prepareMedia: store.ensureMediaReady,
        frameNumbers: [at],
      })
      try {
        const pixels = copyImage(await capture.renderToCanvas(at))
        verify()
        try {
          verifyTimelineVersion(origin, timelineVersion(store))
        } catch {
          throw new PtcError('clip_changed', '时间轴在渲染时发生变化')
        }
        return pixels
      } finally {
        await capture.dispose()
      }
    }
    if (typeof src === 'string') {
      check(src.startsWith('/'), '需要工程绝对路径', 'path_invalid')
      fs.stat(src)
      const item = resolveLibraryEntry(src)
      check(
        item.kind === 'asset' &&
          'mediaType' in item.asset &&
          ['image', 'video'].includes(item.asset.mediaType),
        '仅支持图片和视频',
        'unsupported_asset_type',
      )
      const asset = item.asset
      check(asset.mediaType === 'video' ? timed : at === undefined, '仅视频需要源帧序号')
      await store.ensureMediaReady(asset.id)
      verify()
      check(asset.mediaStatus === 'ready', '素材不可用', 'asset_not_ready')
      if (timed) check(at < (asset.duration ?? 0), '源帧越界', 'time_out_of_range')
      const version = mediaVersion(asset)
      const data = await fs.frame(src, timed ? at : 0)
      verify()
      const current = resolveLibraryEntry(src)
      check(
        current.kind === 'asset' && current.asset === asset && mediaVersion(asset) === version,
        '素材读取时发生变化',
        'clip_changed',
      )
      return data
    }
    record(src, ['attachmentId'])
    check(typeof src.attachmentId === 'string' && src.attachmentId.trim())
    check(at === undefined, '静态附件不接受帧号')
    const bitmap = await createImageBitmap(await original(context, src.attachmentId, verify), {
      imageOrientation: 'from-image',
    })
    try {
      verify()
      return copyImage(bitmap)
    } finally {
      bitmap.close()
    }
  } catch (e) {
    verify()
    if (e instanceof Error && 'code' in e && typeof e.code === 'string') throw e
    throw new PtcError(req.timeline ? 'render_failed' : 'decode_failed', '无法读取画面')
  }
}

export async function show(
  pixels: Pixels[],
  context: ToolExecutionContext,
  verify: () => void,
  output: RunOutput,
  attachments: ToolAttachmentRef[],
) {
  const staged: ToolAttachmentRef[] = []
  check(context.stageImage, '会话未提供图片暂存', 'unavailable')
  for (const frame of pixels) {
    verify()
    const { width, height } = frame
    const full = new OffscreenCanvas(width, height)
    const preview = document.createElement('canvas')
    try {
      const scale = Math.min(1, AGENT_MAX_IMAGE_EDGE / Math.max(width, height))
      preview.width = Math.max(1, Math.round(width * scale))
      preview.height = Math.max(1, Math.round(height * scale))
      full
        .getContext('2d')!
        .putImageData(new ImageData(rgba(frame, 640 * 1024 ** 2), width, height), 0, 0)
      preview.getContext('2d')!.drawImage(full, 0, 0, preview.width, preview.height)
      const { blob } = await encodeAgentCanvas(preview, context.signal)
      verify()
      staged.push(
        context.stageImage({
          blob,
          width: preview.width,
          height: preview.height,
          description: '脚本预览，原图 ' + width + '×' + height,
        }),
      )
    } finally {
      preview.width = preview.height = full.width = full.height = 0
    }
  }
  for (const id of staged) {
    output.shown.push({ type: 'image', attachmentIndex: attachments.length })
    attachments.push(id)
  }
}

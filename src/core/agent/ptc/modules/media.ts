import { abortable } from '@/core/utils/abortable'
import { assetFiles, type Pixels, type FileOperationContext } from '@/core/asset/files'
import { pixelCount, rgba } from '@/core/asset/files/pixels'
import { original, fileContext } from './access'
import { encodeAgentCanvas } from '../../services/agentImageService'
import { AGENT_MAX_IMAGE_EDGE } from '../../constants/visual'
import type { ToolExecutionContext } from '../../runtime/toolTypes'
import type { ResultCollector } from '../runtime/result'
import type { Handler } from '../sdk/handler'
import { check, record, PtcError, type Request } from '../shared/protocol'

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
  fs: FileOperationContext,
  context: ToolExecutionContext,
  verify: () => void,
  onCleanupError?: (error: unknown) => void,
) {
  verify()
  const store = fs.store
  const [src, at, options] = req.args
  const { signal } = context
  const timed = typeof at === 'number' && Number.isSafeInteger(at) && at >= 0
  try {
    if (options !== undefined) {
      record(options, ['pixelFormat'])
      check(
        !req.timeline && typeof src === 'string' && timed && options.pixelFormat === 'gray8',
        '仅资产库视频支持 pixelFormat: "gray8"',
      )
    }
    if (req.timeline) {
      check(timed, '需要工程帧')
      check(at < store.totalDurationFrames, '工程帧越界', 'time_out_of_range')
      const { width, height } = store.videoResolution
      pixelCount(width, height)
      const capture = store.createTimelineFrameCaptureSession({
        signal,
        onCleanupError,
        frameNumbers: [at],
      })
      try {
        const canvas = await capture.renderToCanvas(at)
        verify()
        return copyImage(canvas)
      } finally {
        await capture.dispose()
      }
    }
    if (typeof src === 'string') {
      check(src.startsWith('/'), '需要工程绝对路径', 'path_invalid')
      check(at === undefined || timed, '需要非负整数帧号')
      return await assetFiles.frame(fs, src, at, options ? 'gray8' : undefined)
    }
    record(src, ['attachmentId'])
    check(typeof src.attachmentId === 'string' && src.attachmentId.trim())
    check(at === undefined, '静态附件不接受帧号')
    const file = await original(context, src.attachmentId, verify)
    verify()
    const bitmap = await abortable(
      createImageBitmap(file, { imageOrientation: 'from-image' }),
      signal,
      (late) => late.close(),
    )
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

export async function outputImage(
  caption: string,
  frame: Pixels,
  context: ToolExecutionContext,
  verify: () => void,
  result: ResultCollector,
) {
  check(context.stageImage, '会话未提供图片暂存', 'unavailable')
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
    const id = context.stageImage({
      blob,
      width: preview.width,
      height: preview.height,
      description: caption,
    })
    result.image(id)
  } finally {
    preview.width = preview.height = full.width = full.height = 0
  }
}

export const readFrame: Handler = async (ctx, req) => ({
  value: null,
  pixels: await readVisual(req, fileContext(ctx), ctx.execution.tool, ctx.assertActive, (error) =>
    ctx.execution.resources.cleanupFailed(error),
  ),
})
export const stageImage: Handler = async (ctx, req) => {
  const [caption] = req.args
  check(typeof caption === 'string' && caption.trim(), 'outputImage 需要非空字符串 caption')
  await outputImage(
    caption,
    req.pixels![0]!,
    ctx.execution.tool,
    ctx.assertActive,
    ctx.execution.result,
  )
  return { value: undefined }
}

import type { VideoSample } from 'mediabunny'
import { useUnifiedStore } from '@/core/unifiedStore'
import { isMediaAsset } from '@/core/asset/types'
import { framesToTimecode } from '@/core/utils/timeUtils'
import { abortable } from '@/core/utils/abortable'
import { hashBlob } from '@/core/utils/hashBlob'
import { FRAME_RATE } from '@/constants/TimeConstants'
import { AgentSessionStore } from '../runtime/AgentSessionStore'
import { readAgentImageSource } from '../services/agentImageService'
import { canvasPixels, type DrawPixels } from '../services/visualDrawing'
import type { VisualFrame, VisualOrigin } from '../visualObservation'
import type { ToolDefinition, ToolExecutionContext, ToolResult, ToolImageInput } from './types'
import { resolveLibraryEntry } from './libraryFileView'
import {
  createViewContactSheet,
  runViewTool,
  singleImage,
  staleObservation,
  viewError,
  viewSampleFrames,
  type Selection,
  type ViewExecution,
  type ViewMediaItem,
} from './viewShared'
import { mediaVersion } from './viewVersion'

export function executeViewMedia(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<ToolResult> {
  return runViewTool<ViewMediaItem>('view_media', args, context, readMedia)
}

function videoPixels(sample: VideoSample): DrawPixels {
  // VideoSample.draw 接受方向修正后的源矩形和目标矩形，准星单独绘制。
  return (ctx, [l, t, r, b], [x, y, right, bottom]) =>
    sample.draw(ctx, l, t, r - l, b - t, x, y, right - x, bottom - y)
}

export async function readMedia(
  item: ViewMediaItem,
  view: ViewExecution,
  selection?: Selection,
): Promise<ToolImageInput> {
  const store = useUnifiedStore()
  const { signal, check, context } = view
  const { source } = item
  const timed = item.at !== undefined || !!item.timeRange
  if (source.kind === 'attachment') {
    if (timed) throw viewError('invalid_arguments', '静态图片不能指定时间。')
    const image = await abortable(
      new AgentSessionStore().readImage(
        { id: context.sessionId, userId: context.userId, projectId: context.projectId },
        source.attachmentId,
        { requireUserReference: true },
      ),
      signal,
    )
    check()
    if (image?.recordKind !== 'user_attachment')
      throw viewError('attachment_not_found', '当前会话未引用这张用户图片。')
    const blob = await abortable(readAgentImageSource(image), signal)
    const version = await hashBlob(blob, signal)
    check()
    if (selection && selection.version !== version) throw staleObservation()
    const bitmap = await abortable(
      createImageBitmap(blob, { imageOrientation: 'from-image' }),
      signal,
      (late) => late.close(),
    )
    try {
      const { width, height } = bitmap
      const result = await singleImage(
        view,
        { source, version },
        { width, height },
        canvasPixels(bitmap),
        selection,
      )
      check()
      const current = await abortable(readAgentImageSource(image), signal)
      if ((await hashBlob(current, signal)) !== version) throw staleObservation()
      return result
    } finally {
      bitmap.close()
    }
  }
  const expected = selection?.source
  // 旧路径下出现同名文件时，绝不能把坐标套到新素材上。
  if (expected?.kind === 'asset' && !store.getMediaItem(expected.assetId))
    throw viewError('file_missing', '请先恢复原始素材。')
  const resolve = () => {
    try {
      return resolveLibraryEntry(source.path)
    } catch (error) {
      if (selection) throw staleObservation()
      throw error
    }
  }
  const entry = resolve()
  if (entry.kind !== 'asset' || !isMediaAsset(entry.asset)) {
    if (selection) throw staleObservation()
    throw viewError('unsupported_asset_type', '请选择图片或视频文件。')
  }
  const media = entry.asset
  if (
    expected?.kind === 'asset' &&
    (media.id !== expected.assetId || media.mediaType !== expected.mediaType)
  )
    throw staleObservation()
  if (media.mediaType !== 'image' && media.mediaType !== 'video')
    throw viewError('unsupported_asset_type', '请选择图片或视频文件。')
  if (media.mediaType === 'image' && timed)
    throw viewError('invalid_arguments', '静态图片不能指定时间。')
  if (media.mediaType === 'video' && !timed)
    throw viewError('invalid_arguments', '视频必须指定 at 或 timeRange。')
  if (media.mediaStatus === 'missing') throw viewError('file_missing', '请先恢复原始素材。')
  await abortable(store.ensureMediaReady(media.id), signal)
  check()
  if (store.getMediaItem(media.id) !== media) throw staleObservation()
  const version = mediaVersion(media)
  const origin: VisualOrigin = {
    source: { ...source, assetId: media.id, mediaType: media.mediaType },
    version,
  }
  if (selection && version !== selection.version) throw staleObservation()
  view.verifySource = () => {
    const current = resolve()
    if (current.kind !== 'asset' || current.asset !== media || mediaVersion(media) !== version)
      throw staleObservation()
  }
  if (media.mediaType === 'image') {
    const bitmap = media.runtime.bunny!.imageClip!
    const { width, height } = bitmap
    return singleImage(view, origin, { width, height }, canvasPixels(bitmap), selection)
  }
  // 直接读取原视频，源时间 0 对应首个可显示时间戳，可能并非容器时间 0。
  const bunny = media.runtime.bunny!.bunnyMedia!
  const { start, end } = await abortable(bunny.getVideoDisplayRange(), signal)
  check()
  const frames = viewSampleFrames(item, Math.ceil((end - start) * FRAME_RATE - 1e-7))
  const getSample = bunny.videoGetSample()
  if (!getSample) throw viewError('frame_unavailable', '素材没有可用视频轨道。')
  const sampled = new Map<number, { record: VisualFrame; sample: VideoSample }>()
  let sheet: ReturnType<typeof createViewContactSheet> | undefined
  try {
    for (const frame of frames) {
      check()
      const sample = await abortable(getSample(start + frame / FRAME_RATE), signal, (late) =>
        late?.close(),
      )
      if (!sample) {
        throw viewError('frame_unavailable', 'at=' + framesToTimecode(frame) + ' 没有可用视频帧。')
      }
      if (sampled.has(sample.timestamp)) {
        sample.close()
        continue
      }
      const record = {
        frame,
        at: framesToTimecode(frame),
        timestamp: sample.timestamp,
        width: sample.displayWidth,
        height: sample.displayHeight,
      }
      sampled.set(sample.timestamp, { sample, record })
      check()
      if (!item.timeRange)
        return await singleImage(view, origin, record, videoPixels(sample), selection)
    }
    const unique = [...sampled.values()]
    sheet = createViewContactSheet(
      unique.map((entry) => entry.record),
      view,
    )
    for (const [index, { sample }] of unique.entries()) sheet.drawFrame(index, videoPixels(sample))
    return await sheet.encode(item, origin)
  } finally {
    sheet?.dispose()
    sampled.forEach(({ sample }) => sample.close())
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 media.readVisual 和 show。 */
export const viewMediaTool: ToolDefinition = { name: 'view_media', execute: executeViewMedia }

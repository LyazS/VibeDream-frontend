import { framesToTimecode } from '@/core/utils/timeUtils'
import { useUnifiedStore } from '@/core/unifiedStore'
import { abortable } from '@/core/utils/abortable'
import { canvasPixels } from '../services/visualDrawing'
import type { ToolDefinition, ToolExecutionContext, ToolResult, ToolImageInput } from './types'
import {
  createViewContactSheet,
  runViewTool,
  singleImage,
  staleObservation,
  viewError,
  viewSampleFrames,
  type Selection,
  type ViewExecution,
  type ViewOptions,
} from './viewShared'
import { timelineVersion, verifyTimelineVersion } from './viewVersion'

export function executeViewTimeline(
  args: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<ToolResult> {
  return runViewTool<ViewOptions>('view_timeline', args, context, readTimeline)
}

export async function readTimeline(
  item: ViewOptions,
  view: ViewExecution,
  selection?: Selection,
): Promise<ToolImageInput> {
  const store = useUnifiedStore()
  const { signal, check } = view
  const missing = new Set<string>()
  for (const clip of store.timelineItems) {
    if (
      clip.mediaType === 'audio' ||
      store.tracks.some((t) => t.id === clip.trackId && !t.isVisible)
    )
      continue
    const media = store.getMediaItem(clip.mediaItemId)
    if (!media || media.mediaStatus === 'missing')
      throw viewError('file_missing', '请先恢复时间轴引用的媒体。')
    if (
      !(clip.mediaType === 'image'
        ? media.runtime.bunny?.imageClip
        : media.runtime.bunny?.bunnyMedia)
    )
      missing.add(media.id)
  }
  for (const id of missing) {
    await abortable(store.ensureMediaReady(id), signal)
    check()
  }
  const imageId = selection?.imageId
  // 快照和版本间禁止 await。预览的临时渲染状态与选中项不进入版本。
  const origin = timelineVersion(store)
  if (selection) verifyTimelineVersion(selection, origin, imageId)
  const duration = store.totalDurationFrames
  const { width, height } = store.videoResolution
  const frames = viewSampleFrames(item, duration)
  const capture = store.createTimelineFrameCaptureSession({
    signal,
    prepareMedia: store.ensureMediaReady,
    frameNumbers: frames,
  })
  view.verifySource = () => {
    verifyTimelineVersion(origin, timelineVersion(store), imageId)
  }
  let sheet: ReturnType<typeof createViewContactSheet> | undefined
  try {
    if (store.customEffectItems.length) {
      // 初始化会重建预览。新图记录编译后的版本，旧图即使编译失败也要检查是否过期。
      try {
        await capture.initialize()
      } finally {
        check()
        const current = timelineVersion(store)
        if (!selection) origin.source.recompileVersion = current.source.recompileVersion
        verifyTimelineVersion(origin, current, imageId)
      }
    }
    const records = frames.map((frame) => ({ frame, at: framesToTimecode(frame), width, height }))
    if (item.timeRange) sheet = createViewContactSheet(records, view)
    for (const [index, record] of records.entries()) {
      check()
      const canvas = await capture.renderToCanvas(record.frame)
      check()
      if (canvas.width !== width || canvas.height !== height) throw staleObservation()
      // 离屏画布在下一次渲染时会复用，立即拷贝本帧。
      if (!sheet) return await singleImage(view, origin, record, canvasPixels(canvas), selection)
      sheet.drawFrame(index, canvasPixels(canvas))
    }
    return await sheet!.encode(item, origin)
  } finally {
    sheet?.dispose()
    await capture.dispose()
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 media.readVisual(media.TIMELINE, frame) 和 show。 */
export const viewTimelineTool: ToolDefinition = {
  name: 'view_timeline',
  execute: executeViewTimeline,
}

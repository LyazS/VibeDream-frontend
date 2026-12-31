import type { Handler } from '../../sdk/handler'
import { visualSource } from '../access'
import { reactive } from 'vue'
import type { assetFiles } from '@/core/asset/files'
import { useUnifiedStore } from '@/core/unifiedStore'
import { runSubjectJob } from '@/core/tracking/client'
import { isTrackingTier } from '@/core/tracking/tiers'
import type { Box } from '@/core/tracking/track'
import type { TrackingJob } from '@/core/tracking/workerProtocol'
import type { ToolExecutionContext } from '../../../runtime/toolTypes'
import { frame } from '../../shared/frames'
import { startPtcProgress } from '../../runtime/progress'
import { check, record, PtcError, type Request } from '../../shared/protocol'

export type VisualFile = (path: string) => ReturnType<typeof assetFiles.visualFile>

export function parseSubjectBox(box: unknown, width: number, height: number): Box {
  check(
    Array.isArray(box) && box.length === 4 && box.every(Number.isFinite),
    '需要 [x,y,width,height]',
  )
  const [x, y, w, h] = box
  check(
    x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height,
    '跟踪框为空或越界',
    'invalid_range',
  )
  return [x, y, w, h]
}

export async function videoSource(
  path: unknown,
  visualFile: VisualFile,
  verify: () => void,
  signal: AbortSignal,
) {
  verify()
  check(typeof path === 'string' && path.startsWith('/'), '需要工程绝对路径', 'path_invalid')
  const { asset } = visualFile(path)
  check(asset.mediaType === 'video', '仅支持视频', 'unsupported_asset_type')
  const assetId = asset.id
  // 文件路径可被其他素材占用。原片重新授权或重建解码资源不改变素材 ID。
  const current = () => {
    verify()
    const { asset: live } = visualFile(path)
    check(live.id === assetId, '视频路径已被其他素材占用', 'clip_changed')
    check(live.mediaStatus === 'ready', '素材不可用', 'asset_not_ready')
    return live
  }
  await useUnifiedStore().ensureMediaReady(assetId, signal)
  const live = current()
  const media = live.runtime.bunny?.bunnyMedia
  check(media?.width && media.height, '素材不可用', 'asset_not_ready')
  const { width, height, clockwiseRotation: rotation } = media
  return {
    media,
    source: { width, height, rotation },
    duration: live.duration ?? 0,
    assetId,
    current,
  }
}

async function video(
  req: Request,
  visualFile: VisualFile,
  verify: () => void,
  signal: AbortSignal,
) {
  verify()
  const [path, input] = req.args
  record(input, ['frame', 'box', 'start', 'stop', 'direction', 'model', 'stopBelow'])
  const { media, source, duration, current } = await videoSource(path, visualFile, verify, signal)
  const {
    frame: pivot,
    box,
    start = 0,
    stop = duration,
    direction = 'both',
    model = 'tgtrack-s224',
    stopBelow,
  } = input
  check(
    frame(start) &&
      frame(stop) &&
      frame(pivot) &&
      start <= pivot &&
      pivot < stop &&
      stop <= duration,
    '需要 0 ≤ start ≤ frame < stop ≤ 素材帧数',
    'invalid_range',
  )
  check(
    direction === 'both' || direction === 'forward' || direction === 'backward',
    '无效的跟踪方向',
  )
  check(typeof model === 'string' && isTrackingTier(model), '无效的跟踪模型')
  check(
    stopBelow === undefined || (typeof stopBelow === 'number' && stopBelow >= 0 && stopBelow <= 1),
    'stopBelow 必须是 0 到 1 之间的数字',
    'invalid_range',
  )
  const job: TrackingJob = {
    type: 'track',
    file: media.getOriFile(),
    source,
    tier: model,
    pivot,
    stopBelow,
    box: parseSubjectBox(box, source.width, source.height),
    span: {
      start: direction === 'forward' ? pivot : start,
      end: direction === 'backward' ? pivot + 1 : stop,
    },
  }
  return { job, current }
}

export async function analyzeSubject(
  req: Request,
  visualFile: VisualFile,
  { signal, toolCallId }: Pick<ToolExecutionContext, 'signal' | 'toolCallId'>,
  verify: () => void,
) {
  const { job, current } = await video(req, visualFile, verify, signal)
  current()
  const progress = reactive({ percent: 0 })
  const release = startPtcProgress(toolCallId, progress, signal)
  try {
    const result = await runSubjectJob(job, signal, (percent) => {
      progress.percent = percent
    }).catch(() => {
      current()
      throw new PtcError('analysis_failed', '主体跟踪失败')
    })
    current()
    return result
  } finally {
    release()
  }
}

export const trackSubject: Handler = async (ctx, req) => ({
  value: await analyzeSubject(req, visualSource(ctx), ctx.execution.tool, ctx.assertActive),
})

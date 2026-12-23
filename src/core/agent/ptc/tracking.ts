import { reactive } from 'vue'
import type { createAssetFileService } from '@/core/asset/files'
import { useUnifiedStore } from '@/core/unifiedStore'
import { runSubjectJob } from '@/core/tracking/client'
import { isTrackingTier } from '@/core/tracking/tiers'
import type { TrackingJob } from '@/core/tracking/workerProtocol'
import type { ToolExecutionContext } from '../tools/types'
import { mediaVersion } from '../tools/viewVersion'
import { frame } from './project'
import { startPtcProgress } from './progress'
import { check, record, PtcError, type Request } from './protocol'

type VisualFile = ReturnType<typeof createAssetFileService>['visualFile']

function selection(req: Request): TrackingJob {
  const [first, input] = req.args
  const image = req.pixels?.[0]
  check(first === null && image && req.pixels?.length === 1, '需要原始图像句柄', 'invalid_handle')
  check(Array.isArray(input) && input.length > 0, '请指定前景点')
  const points = input.map((point: unknown) => {
    record(point, ['x', 'y', 'label'])
    const { x, y, label = 1 } = point
    check(
      typeof x === 'number' &&
        x >= 0 &&
        x < image.width &&
        typeof y === 'number' &&
        y >= 0 &&
        y < image.height,
      '选点超出图像',
      'invalid_range',
    )
    check(label === 0 || label === 1, 'label 只接受 0 或 1')
    return { x, y, label } as const
  })
  check(
    points.some((p) => p.label === 1),
    '至少需要一个前景点',
  )
  return { type: 'segment', image, points }
}

async function video(req: Request, visualFile: VisualFile, verify: () => void) {
  const [path, input] = req.args
  check(typeof path === 'string' && path.startsWith('/'), '需要工程绝对路径', 'path_invalid')
  record(input, ['frame', 'box', 'start', 'stop', 'direction', 'model', 'stopBelow'])
  const { asset } = visualFile(path)
  check(asset.mediaType === 'video', '仅支持视频', 'unsupported_asset_type')
  await useUnifiedStore().ensureMediaReady(asset.id)
  verify()
  const media = asset.runtime.bunny?.bunnyMedia
  check(
    asset.mediaStatus === 'ready' && media?.width && media.height,
    '素材不可用',
    'asset_not_ready',
  )
  const duration = asset.duration ?? 0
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
  check(
    Array.isArray(box) && box.length === 4 && box.every(Number.isFinite),
    '需要 [x,y,width,height]',
  )
  const [x, y, w, h] = box
  const { width, height, clockwiseRotation: rotation } = media
  check(
    x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height,
    '跟踪框为空或越界',
    'invalid_range',
  )
  const version = mediaVersion(asset)
  const current = () => {
    verify()
    check(
      visualFile(path).asset === asset &&
        asset.mediaStatus === 'ready' &&
        mediaVersion(asset) === version,
      '跟踪期间视频已变化',
      'clip_changed',
    )
  }
  current()
  const job: TrackingJob = {
    type: 'track',
    file: media.getOriFile(),
    source: { width, height, rotation },
    tier: model,
    pivot,
    stopBelow,
    box: [x, y, w, h],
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
  const { job, current } =
    req.name === 'ai.subjectBox'
      ? { job: selection(req), current: verify }
      : await video(req, visualFile, verify)
  const progress = reactive({ percent: 0 })
  const release = startPtcProgress(toolCallId, progress)
  try {
    const result = await runSubjectJob(job, signal, (percent) => {
      progress.percent = percent
    }).catch(() => {
      current()
      throw new PtcError(
        'analysis_failed',
        job.type === 'segment' ? '主体选框失败' : '主体跟踪失败',
      )
    })
    current()
    return result
  } finally {
    release()
  }
}

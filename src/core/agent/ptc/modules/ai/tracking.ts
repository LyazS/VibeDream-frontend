import type { Handler } from '../../sdk/handler'
import { sourceRange, videoSource, parseSubjectBox } from './source'
import { reactive } from 'vue'
import { runSubjectJob } from '../../ai/tracking/client'
import { isTrackingTier } from '../../ai/tracking/tiers'
import type { TrackingJob } from '../../ai/tracking/workerProtocol'
import type { CallContext } from '../../runtime/execution'
import { frame } from '../../shared/frames'
import { startPtcProgress } from '../../runtime/progress'
import { check, record, PtcError, type Request } from '../../shared/protocol'

async function video(ctx: CallContext, req: Request) {
  const [path, input] = req.args
  record(input, ['frame', 'box', 'start', 'stop', 'direction', 'model', 'stopBelow'])
  const { file, source, duration } = await videoSource(ctx, path)
  const { start, stop } = sourceRange(input, duration)
  const { frame: pivot, box, direction = 'both', model = 'tgtrack-s224', stopBelow } = input
  check(
    frame(pivot) && start <= pivot && pivot < stop,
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
    file,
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
  return job
}

export const trackSubject: Handler = async (ctx, req) => {
  const {
    execution: { signal, toolCallId },
    assertActive,
  } = ctx
  const job = await video(ctx, req)
  assertActive()
  const progress = reactive({ percent: 0 })
  const release = startPtcProgress(toolCallId, progress, signal)
  try {
    const value = await runSubjectJob(job, {
      signal,
      assertActive,
      onProgress(percent) {
        progress.percent = percent
      },
    })
    assertActive()
    return { value }
  } catch (error) {
    assertActive()
    if (error instanceof PtcError) throw error
    throw new PtcError('analysis_failed', '主体跟踪失败')
  } finally {
    release()
  }
}

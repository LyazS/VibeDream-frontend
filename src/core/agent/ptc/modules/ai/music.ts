import { reactive } from 'vue'
import { detectBeatThis } from '../../ai/beatthis/client'
import { analyzeMusicStructure } from '../../ai/music-analysis/music-analysis'
import {
  MUSIC_ANALYSIS_MAX_DURATION_SECONDS,
  MUSIC_ANALYSIS_MIN_DURATION_SECONDS,
  supportsMusicDuration,
} from '../../ai/music-analysis/types'
import { audioSource, sourceRange } from './source'
import type { CallContext } from '../../runtime/execution'
import { startPtcProgress } from '../../runtime/progress'
import type { Handler } from '../../sdk/handler'
import { check, PtcError } from '../../shared/protocol'
import type { BeatDetection, MusicAnalysis, SourceRange } from '../../shared/sdk.generated'

async function analyze<T>(
  ctx: CallContext,
  run: (update: (fraction: number) => void) => Promise<T>,
) {
  const { signal, toolCallId } = ctx.execution
  const progress = reactive({ percent: 0 })
  const release = startPtcProgress(toolCallId, progress, signal)
  const update = (fraction: number) => {
    ctx.assertActive()
    check(Number.isFinite(fraction), '分析进度无效', 'analysis_failed')
    progress.percent = Math.max(progress.percent, Math.min(100, Math.round(fraction * 100)))
  }
  try {
    ctx.assertActive()
    const value = await run(update)
    ctx.assertActive()
    return { value }
  } catch (error) {
    ctx.assertActive()
    if (error instanceof PtcError) throw error
    throw new PtcError('analysis_failed', '本地音频分析失败，请检查音轨、模型资源与浏览器支持')
  } finally {
    release()
  }
}

export const detectBeats: Handler = async (ctx, { args }) => {
  const { file, duration } = await audioSource(ctx, args[0])
  const { start, stop } = sourceRange((args[1] ?? {}) as SourceRange, duration)
  return analyze<BeatDetection>(ctx, async (update) => {
    const beats = await detectBeatThis({ start, stop }, file, {
      signal: ctx.execution.signal,
      assertActive: ctx.assertActive,
      onProgress: ({ current, total }) => update(current / total),
    })
    return { timeBase: 'source', start, stop, beats }
  })
}

export const analyzeMusic: Handler = async (ctx, { args }) => {
  const { file, seconds } = await audioSource(ctx, args[0])
  check(
    supportsMusicDuration(seconds),
    `音乐结构分析仅支持 ${MUSIC_ANALYSIS_MIN_DURATION_SECONDS}–${MUSIC_ANALYSIS_MAX_DURATION_SECONDS} 秒的原素材，短素材可用 ai.detectBeats`,
    'invalid_range',
  )
  return analyze<MusicAnalysis>(ctx, (update) =>
    analyzeMusicStructure(file, seconds, {
      signal: ctx.execution.signal,
      assertActive: ctx.assertActive,
      onProgress: ({ progress }) => update(progress),
    }),
  )
}

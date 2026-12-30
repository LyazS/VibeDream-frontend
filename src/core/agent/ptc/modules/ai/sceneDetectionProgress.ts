import { reactive } from 'vue'
import type { TransNetV2ProgressEvent } from '@/core/utils/transnetv2/types'
import { startPtcProgress } from '../../runtime/progress'

export function startSceneDetectionProgress(toolCallId: string, signal: AbortSignal) {
  const state = reactive({ percent: 0 })
  function update(current: number, total: number) {
    // 快速检测整理峰值时还会逐个回报切点位置，进度不应随之倒退。
    if (total > 0) {
      state.percent = Math.max(state.percent, Math.min(100, Math.round((current / total) * 100)))
    }
  }

  return {
    dispose: startPtcProgress(toolCallId, state, signal),
    callbacks: {
      onModelProgress({ current, total }: TransNetV2ProgressEvent) {
        update(current, total)
      },
      onFallback() {
        state.percent = 0
      },
      onFallbackProgress: update,
    },
  }
}

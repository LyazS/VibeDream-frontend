import { reactive } from 'vue'
import type { ProgressCounts } from '../../ai/runtime/progress'
import { startPtcProgress } from '../../runtime/progress'

export function startSceneDetectionProgress(toolCallId: string, signal: AbortSignal) {
  const state = reactive({ percent: 0 })
  return {
    dispose: startPtcProgress(toolCallId, state, signal),
    callbacks: {
      onProgress({ current, total }: ProgressCounts) {
        if (total > 0)
          state.percent = Math.max(
            state.percent,
            Math.min(100, Math.round((current / total) * 100)),
          )
      },
      onFallback() {
        state.percent = 0
      },
    },
  }
}

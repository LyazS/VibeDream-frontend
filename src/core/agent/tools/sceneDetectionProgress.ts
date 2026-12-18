import { reactive, shallowReactive } from 'vue'
import type { TransNetV2ProgressEvent } from '@/core/utils/transnetv2/types'

interface SceneProgress {
  percent: number
}

// 仅供正在运行的工具卡片读取，不写入会话历史或模型结果。
const active = shallowReactive(new Map<string, SceneProgress>())

export function getSceneDetectionProgress(toolCallId: string) {
  return active.get(toolCallId)
}

export function startSceneDetectionProgress(toolCallId: string, signal: AbortSignal) {
  const state = reactive<SceneProgress>({ percent: 0 })
  active.set(toolCallId, state)

  function dispose() {
    signal.removeEventListener('abort', dispose)
    if (active.get(toolCallId) === state) active.delete(toolCallId)
  }
  signal.addEventListener('abort', dispose, { once: true })

  function update(current: number, total: number) {
    // 快速检测整理峰值时还会逐个回报切点位置，进度不应随之倒退。
    if (total > 0) {
      state.percent = Math.max(state.percent, Math.min(100, Math.round((current / total) * 100)))
    }
  }

  return {
    dispose,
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

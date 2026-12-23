import { shallowReactive } from 'vue'
import { getSceneDetectionProgress } from '../tools/sceneDetectionProgress'

// 只跟踪有进度条的子调用，避免逐帧读取等高频操作反复更新卡片。
const progress = shallowReactive(new Map<string, string | { percent: number }>())

export function getPtcProgress(id: string) {
  const item = progress.get(id)
  return typeof item === 'string' ? getSceneDetectionProgress(item) : item
}

export function startPtcProgress(id: string, source: string | { percent: number }) {
  progress.set(id, source)
  return () => {
    if (progress.get(id) === source) progress.delete(id)
  }
}

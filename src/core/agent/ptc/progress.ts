import { shallowReactive } from 'vue'

// 只跟踪有进度条的子调用，避免逐帧读取等高频操作反复更新卡片。
const progress = shallowReactive(new Map<string, string>())

export function getPtcProgress(id: string) {
  return progress.get(id)
}

export function startPtcProgress(id: string, subcallId: string) {
  progress.set(id, subcallId)
  return () => {
    if (progress.get(id) === subcallId) progress.delete(id)
  }
}

import type { PanelVisibility } from '@/core/agent/doodle/location'

const key = (userId: string) => 'lightcut:doodle:panels:' + userId

export function readPanels(userId: string | undefined): PanelVisibility {
  try {
    const saved = userId && localStorage.getItem(key(userId))
    if (saved) {
      const panels = JSON.parse(saved)
      return { library: panels?.library !== false, timeline: panels?.timeline !== false }
    }
  } catch {
    // 首次使用或浏览器存储不可用时都展开。
  }
  return { library: true, timeline: true }
}

export function savePanels(userId: string | undefined, panels: PanelVisibility) {
  if (!userId) return
  try {
    localStorage.setItem(key(userId), JSON.stringify(panels))
  } catch {
    // 禁止本地存储时仍可切换本次布局。
  }
}

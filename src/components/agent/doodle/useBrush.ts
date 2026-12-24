import { shallowRef, watch } from 'vue'
import { defaultBrush, type Brush } from '@/core/agent/doodle/ink'

export const colors = {
  yellow: defaultBrush.color,
  orange: '#ff994f',
  red: '#ff6268',
  purple: '#c395ff',
  blue: '#5ab6ff',
  green: '#57dfa2',
  white: '#ffffff',
}
export const widths = [2, defaultBrush.width, 8, 12]

/** 只保存当前用户的画笔选择，退出涂鸦时不保留任何笔迹。 */
export function useBrush(userId: string | undefined) {
  const brush = shallowRef<Brush>(defaultBrush)
  if (!userId) return brush
  const key = 'lightcut:doodle:brush:' + userId
  try {
    const saved = localStorage.getItem(key)
    if (saved) {
      const { color, width } = JSON.parse(saved)
      if (Object.values(colors).includes(color) && widths.includes(width)) {
        brush.value = { color, width }
      }
    }
  } catch {
    // 存储不可用或数据损坏时使用默认画笔。
  }
  watch(brush, (value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      // 即使浏览器禁止保存，当前窗口仍可换笔。
    }
  })
  return brush
}

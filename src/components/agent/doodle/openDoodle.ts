import type { InjectionKey } from 'vue'

export const openDoodleKey: InjectionKey<() => void> = Symbol('openDoodle')

export const doodleKeyCode = 'KeyV'

/** 入口和画线只响应单独的 V 键，保留系统粘贴等组合键。 */
export function isDoodleShortcut(event: KeyboardEvent) {
  return (
    event.code === doodleKeyCode &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey
  )
}

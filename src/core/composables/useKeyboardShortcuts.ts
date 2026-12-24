import { onMounted, onUnmounted } from 'vue'

// primary 在 macOS 上对应 Command，其他平台对应 Ctrl。提示和事件匹配共用这份定义。
const shortcuts = [
  { action: 'undo', key: 'Z', primary: true, shift: false },
  { action: 'redo', key: 'Z', primary: true, shift: true },
  { action: 'deleteSelection', key: 'Delete', primary: false, shift: false },
  { action: 'save', key: 'S', primary: true, shift: false },
  { action: 'export', key: 'E', primary: true, shift: false },
] as const

type ShortcutAction = (typeof shortcuts)[number]['action']
type ShortcutHandlers = Record<ShortcutAction, () => void | Promise<unknown>>

function isMac() {
  return /Mac/.test(navigator.platform)
}

export function shortcutTitle(title: string, action: ShortcutAction) {
  const shortcut = shortcuts.find((entry) => entry.action === action)!
  const mac = isMac()
  // Mac 紧凑键盘上的 Fn + ⌫ 产生标准 Delete 事件。
  const key = mac && shortcut.key === 'Delete' ? 'Fn+⌫' : shortcut.key
  const keys = [shortcut.primary && (mac ? '⌘' : 'Ctrl'), shortcut.shift && 'Shift', key]
  return `${title} (${keys.filter(Boolean).join('+')})`
}

export function isEditing(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  // 滑块调整后仍可直接撤销。
  return (
    target.isContentEditable ||
    target.matches('input:not([type="range"]), textarea, select, [role="textbox"]')
  )
}

export function editorShortcutsBlocked() {
  return !!document.querySelector('[data-block-editor-shortcuts], dialog[open], [role="dialog"]')
}

export function useKeyboardShortcuts(handlers: ShortcutHandlers, enabled: () => boolean) {
  async function handleKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.altKey || !enabled()) return

    const mac = isMac()
    const shortcut = shortcuts.find(
      ({ key, primary, shift }) =>
        event.key.toLowerCase() === key.toLowerCase() &&
        event.ctrlKey === (primary && !mac) &&
        event.metaKey === (primary && mac) &&
        event.shiftKey === shift,
    )
    if (!shortcut || isEditing(event.target)) return
    // 遮罩可能已打开但尚未获得焦点，包括挂载到 body 的弹窗。
    if (editorShortcutsBlocked()) return

    event.preventDefault()
    if (event.repeat) return
    try {
      await handlers[shortcut.action]()
    } catch (error) {
      console.error('编辑器快捷键执行失败', shortcut.action, error)
    }
  }

  onMounted(() => window.addEventListener('keydown', handleKeyDown))
  onUnmounted(() => window.removeEventListener('keydown', handleKeyDown))
}

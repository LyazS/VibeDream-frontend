import { watch, type ShallowRef } from 'vue'

/** 在按钮外点击或按 Escape 时撤回删除确认，保留首次点击后的布局直到点击结束。 */
export function useDeleteConfirmation<T extends { button: EventTarget }>(
  deleting: ShallowRef<T | undefined>,
) {
  watch(deleting, (pending, _, onCleanup) => {
    if (!pending) return
    // Capture outside clicks even when a panel stops propagation. Wait for click
    // so shrinking the label doesn't move the next button under the pointer.
    const outside = (event: MouseEvent) => {
      if (!event.composedPath().includes(pending.button)) deleting.value = undefined
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        deleting.value = undefined
      }
    }
    document.addEventListener('click', outside, true)
    document.addEventListener('keydown', escape, true)
    onCleanup(() => {
      document.removeEventListener('click', outside, true)
      document.removeEventListener('keydown', escape, true)
    })
  })
}

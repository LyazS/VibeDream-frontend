<template>
  <dialog
    ref="dialog"
    class="doodle"
    :class="{ leaving }"
    :aria-label="t('aiPanel.doodle.mode')"
    @keydown.stop
    @keyup.stop
    @cancel.prevent
    @dragover.prevent
    @drop.prevent
  >
    <DoodleSurface
      v-if="board"
      ref="surface"
      :editor="editor"
      :board="board"
      :source="source"
      :failed="failed"
      @retry="readPreview"
      :initial-pointer="pointer"
      :locked="busy"
      @finish="finish"
      @close="dismiss()"
      @notice="notify"
    />
    <div v-if="notice" class="notice" role="alert">{{ notice }}</div>
  </dialog>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'
import { editorShortcutsBlocked, isEditing } from '@/core/composables/useKeyboardShortcuts'
import { snapshotBoard, type Board } from '@/core/agent/doodle/capture'
import { distance, TapPair } from '@/core/agent/doodle/ink'
import type { Point } from '@/core/agent/doodle/location'
import { AGENT_MAX_IMAGE_COUNT, DOODLE_BACKGROUND } from '@/core/agent/constants/visual'
import type { DoodleData } from '@/core/agent/types'
import DoodleSurface from './DoodleSurface.vue'
import { isDoodleShortcut } from './openDoodle'
import { readPanels } from './panelPreferences'

const props = defineProps<{ editor: HTMLElement }>()
const emit = defineEmits<{ attached: [] }>()
const store = useUnifiedStore()
const { t } = useAppI18n()
const dialog = useTemplateRef('dialog')
const surface = useTemplateRef('surface')
const board = shallowRef<Board>()
const source = shallowRef<HTMLCanvasElement>()
const busy = ref(false)
const failed = ref(false)
const leaving = ref(false)
const notice = ref('')
let noticeTimer: number
let operation: AbortController | undefined
let pointer: Point | undefined

function notify(message: string) {
  notice.value = message
  clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => (notice.value = ''), 3200)
}

function close() {
  operation?.abort()
  operation = undefined
  dialog.value?.close()
  board.value = undefined
  source.value = undefined
  failed.value = false
  busy.value = false
  leaving.value = false
  notice.value = ''
  clearTimeout(noticeTimer)
  reset()
}

async function dismiss(attached = false) {
  if (leaving.value || (busy.value && !attached)) return
  const current = operation
  busy.value = leaving.value = true
  await surface.value?.leave()
  if (!current || operation !== current) return
  close()
  if (attached) emit('attached')
}

function unavailable() {
  if (!store.currentUser?.id) return t('aiPanel.errors.loginRequired')
  if (store.agentPendingInteraction) return t('aiPanel.doodle.waiting')
  if (!store.agentReady || !store.agentDraftEditable) return t('aiPanel.errors.unavailable')
  if (store.agentDraft.images.length >= AGENT_MAX_IMAGE_COUNT)
    return t('common.chat.imageCountLimit', { count: AGENT_MAX_IMAGE_COUNT })
}

async function open() {
  if (
    operation ||
    !dialog.value ||
    editorShortcutsBlocked() ||
    !store.isProjectTimelineReady ||
    store.showProjectLoadingProgress
  )
    return
  const problem = unavailable()
  if (problem) return store.messageWarning(problem)
  const controller = new AbortController()
  operation = controller
  dialog.value.showModal()
  try {
    await store.pause()
    await nextTick()
    controller.signal.throwIfAborted()
    board.value = snapshotBoard(store, props.editor, readPanels(store.currentUser?.id))
    void readPreview()
  } catch {
    if (controller.signal.aborted || leaving.value) return
    close()
    store.messageWarning(t('aiPanel.doodle.captureFailed'))
  }
}
defineExpose({ open })

// 解码和动画并行，读取失败时仍能在当前窗口重试，不能用空画面完成附件。
async function readPreview() {
  const current = operation
  if (!current || !board.value) return
  failed.value = false
  const signal = AbortSignal.any([current.signal, AbortSignal.timeout(5000)])
  try {
    const frame = await store.copyPreviewFrame(board.value.layout.frame, signal)
    signal.throwIfAborted()
    source.value = frame
  } catch {
    if (!current.signal.aborted) failed.value = true
  }
}

async function finish(file: Promise<File>, data: DoodleData) {
  const current = operation
  if (!current || busy.value) return
  busy.value = true
  try {
    const image = await file
    if (current.signal.aborted) return
    const problem = unavailable()
    if (problem) return notify(problem)
    const result = store.addAgentDraftDoodle(image, data)
    if (!result || result.exceededLimit) return notify(t('aiPanel.doodle.imageFailed'))
    await dismiss(true)
  } catch {
    if (!current.signal.aborted) notify(t('aiPanel.doodle.imageFailed'))
  } finally {
    if (operation === current) busy.value = false
  }
}

// 只有按下和松开 V 都满足条件才计数。入口与画布使用独立的双击状态。
const taps = new TapPair()
let pressed: { time: number; pointer?: Point } | undefined
let dragging = false
let pointerDown = false
function reset() {
  taps.reset()
  pressed = undefined
  dragging = false
  pointerDown = false
}
function protectedInput(event: KeyboardEvent) {
  return (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    isEditing(event.target) ||
    (event.target instanceof Element && event.target.closest('input, a[href]')) ||
    pointerDown ||
    dragging ||
    editorShortcutsBlocked() ||
    !!document.querySelector('.mx-context-menu') ||
    !store.isProjectTimelineReady ||
    store.showProjectLoadingProgress
  )
}
function key(event: KeyboardEvent) {
  if (dialog.value?.open || event.repeat) return
  if (!isDoodleShortcut(event) || protectedInput(event)) {
    taps.reset()
    pressed = undefined
    return
  }
  if (event.type === 'keydown') pressed = { time: event.timeStamp, pointer }
  else if (pressed) {
    const start = pressed
    pressed = undefined
    if (taps.tap('keyboard', start.time, event.timeStamp, start.pointer)) void open()
  }
}
function track(event: PointerEvent) {
  pointer = { x: event.clientX, y: event.clientY }
  if (!dialog.value?.open) {
    pointerDown = !!event.buttons
    if (pointerDown || (pressed?.pointer && distance(pressed.pointer, pointer) >= 4)) {
      pressed = undefined
      taps.reset()
    }
  }
}
function dragStart() {
  reset()
  dragging = true
}
const listeners = new AbortController()
onMounted(() => {
  const { signal } = listeners
  window.addEventListener('keydown', key, { signal })
  window.addEventListener('keyup', key, { signal })
  window.addEventListener('pointermove', track, { signal, capture: true })
  window.addEventListener('pointerdown', track, { signal, capture: true })
  window.addEventListener('pointerup', track, { signal, capture: true })
  window.addEventListener(
    'pointercancel',
    () => {
      pointerDown = false
    },
    { signal, capture: true },
  )
  window.addEventListener('dragstart', dragStart, { signal, capture: true })
  window.addEventListener('dragend', reset, { signal, capture: true })
  window.addEventListener('blur', reset, { signal })
})
// 未完成的内容只归当前弹窗所有。切换账户、工程和会话时立即丢弃，包括迟到的异步结果。
watch([() => store.agentSessionId, () => store.currentUser?.id, () => store.projectId], close, {
  flush: 'sync',
})
onBeforeUnmount(() => {
  close()
  listeners.abort()
})
</script>

<style scoped>
.doodle {
  position: fixed;
  inset: 0;
  margin: 0;
  border: 0;
  padding: 0;
  width: 100vw;
  height: 100vh;
  max-width: none;
  max-height: none;
  background: v-bind(DOODLE_BACKGROUND);
  color: #eee;
  overflow: hidden;
  user-select: none;
  touch-action: none;
  -webkit-font-smoothing: antialiased;
}
.doodle::backdrop {
  background: transparent;
}
@media (prefers-reduced-motion: no-preference) {
  .doodle[open] {
    animation: dim 220ms ease-out;
  }
  .doodle.leaving {
    animation: fade 180ms ease-in forwards;
  }
  @keyframes dim {
    from {
      background-color: transparent;
    }
  }
  @keyframes fade {
    to {
      background-color: transparent;
    }
  }
}
.notice {
  position: absolute;
  font-size: 13px;
  inset: auto 50% 72px auto;
  transform: translateX(50%);
  width: max-content;
  max-width: calc(100% - 32px);
  background: #222229;
  padding: 10px 16px;
  border-radius: 10px;
  box-shadow: 0 4px 20px #0006;
  pointer-events: none;
}
</style>

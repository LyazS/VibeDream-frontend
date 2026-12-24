<template>
  <div
    ref="surface"
    class="surface"
    :class="{ drawing, editing: edit }"
    tabindex="-1"
    @pointermove="onMove"
    @pointerdown="onDown"
    @pointerup="onUp"
    @wheel.prevent.stop="wheel"
    @auxclick.prevent
    @pointercancel="interrupt"
    @lostpointercapture="interrupt"
    @keydown="keyDown"
    @keyup="keyUp"
    @contextmenu="!edit && $event.preventDefault()"
  >
    <canvas ref="preview" class="panel preview" :style="panelStyle(layout.preview)" />
    <canvas
      v-show="layout.panels.library"
      id="doodle-library"
      ref="library"
      class="panel library"
      :style="panelStyle(layout.library)"
      :aria-label="label('library')"
    />
    <canvas
      v-show="layout.panels.timeline"
      id="doodle-timeline"
      ref="timeline"
      class="panel ruler"
      :style="panelStyle(layout.timeline)"
      :aria-label="label('timeline')"
    />
    <canvas ref="paper" class="paper" :style="paperStyle" />
    <canvas ref="live" class="paper" :style="paperStyle" />
    <button
      v-for="note in drawingState.notes"
      :key="note.id"
      class="marker"
      :style="at(center(note))"
      :aria-label="label('note', { n: note.id })"
      :aria-description="note.text"
      :disabled="!!edit || locked"
      @pointerenter="showNote(note)"
      @pointerleave="leaveNote(note)"
      @focus="showNote(note, true)"
      @blur="leaveNote(note)"
      @click="editNote(note)"
    />
    <div
      v-if="hover && !drawing && !edit"
      class="bubble"
      :style="popup(hover, false)"
      role="tooltip"
    >
      {{ hover.text }}
    </div>
    <div v-if="edit" class="note" :style="popup(edit, true)">
      <header>
        <strong>{{ label('note', { n: edit.id }) }}</strong>
        <span>{{ locationLabel(edit) }}</span>
        <button :aria-label="label('cancel')" @click="endEdit"><RiCloseLine /></button>
      </header>
      <textarea
        ref="text"
        v-model="edit.text"
        :placeholder="label('placeholder')"
        :aria-label="label('note', { n: edit.id })"
        maxlength="600"
        @compositionstart="composing = true"
        @compositionend="composing = false"
      />
      <footer>
        <button :aria-label="label('delete')" @click="removeNote"><RiDeleteBinLine /></button>
        <small>{{ label('newline') }}</small>
        <button class="primary" :disabled="!edit.text.trim()" @click="confirm">
          {{ label('confirm') }} <RiCornerDownLeftLine />
        </button>
      </footer>
    </div>

    <div class="chrome" :inert="drawing || !!edit || locked">
      <div
        class="toolbar"
        :class="{ above: bar.y + 80 > viewport.height }"
        role="toolbar"
        @mousedown.prevent
        :aria-label="label('mode')"
        :style="{ ...at(bar), width: toolbarWidth + 'px' }"
      >
        <button class="grip" :aria-label="label('move')" @pointerdown="drag" @keydown="moveBar">
          <RiDraggable />
        </button>
        <DoodleBrush v-model="brush" v-model:open="brushOpen" :above="brushAbove" />
        <button
          v-for="name in panelNames"
          :key="name"
          type="button"
          class="panel-toggle"
          :aria-controls="'doodle-' + name"
          :aria-expanded="layout.panels[name]"
          :aria-label="
            label(layout.panels[name] ? 'hidePanel' : 'showPanel', { panel: label(name) })
          "
          @click="panels.toggle(name)"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            stroke-width="1.55"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="1.75" y="2.5" width="16.5" height="15" rx="2.6" />
            <path :d="name === 'library' ? 'M7 3v14' : 'M2 12.7h16'" />
            <path
              class="chevron"
              :d="name === 'library' ? 'm14 7.5-2.5 2.5 2.5 2.5' : 'm7.5 6.5 2.5 2.5 2.5-2.5'"
            />
          </svg>
        </button>
        <span class="divider" />
        <button
          :aria-label="shortcutTitle(label('undo'), 'undo')"
          :disabled="!canUndo"
          @click="step(true)"
        >
          <RiArrowGoBackLine />
        </button>
        <button
          :aria-label="shortcutTitle(label('redo'), 'redo')"
          :disabled="!canRedo"
          @click="step(false)"
        >
          <RiArrowGoForwardLine />
        </button>
        <button :aria-label="label('clear')" :disabled="!hasContent" @click="history.clear">
          <RiDeleteBinLine />
        </button>
        <button
          class="finish"
          :aria-label="label('finish') + ' (Enter)'"
          :disabled="!hasContent || !source || locked"
          @click="finish()"
        >
          <RiCheckLine />
        </button>
        <button :aria-label="label('close') + ' (Esc)'" @click="emit('close')">
          <RiCloseLine />
        </button>
      </div>
      <div v-if="failed" class="retry" role="alert">
        {{ label('captureFailed') }}
        <button type="button" @click="retry">{{ t('common.retry') }}</button>
      </div>
      <div v-if="guide" class="guide" @mousedown.prevent>
        <span
          >{{ label('hold') }} <kbd>V</kbd> {{ label('or') }} <kbd>{{ label('left') }}</kbd>
          {{ label('draw') }}</span
        >
        <span>{{ label('double') }}</span>
        <span><kbd>Enter</kbd> {{ label('finish') }}</span>
        <span><kbd>Esc</kbd> {{ label('collapse') }}</span>
        <button :aria-label="label('dismiss')" @click="dismiss"><RiCloseLine /></button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import {
  RiCloseLine,
  RiDeleteBinLine,
  RiCheckLine,
  RiDraggable,
  RiCornerDownLeftLine,
  RiArrowGoBackLine,
  RiArrowGoForwardLine,
} from '@remixicon/vue'
import { useAppI18n } from '@/core/composables/useI18n'
import { shortcutTitle } from '@/core/composables/useKeyboardShortcuts'
import { sizeCanvas, type Board } from '@/core/agent/doodle/capture'
import type { DoodleData } from '@/core/agent/types'
import { useBoardPanels } from './useBoardPanels'
import { createDoodleHistory } from '@/core/agent/doodle/history'
import { fit, markerCenter, paintDrawing } from '@/core/agent/doodle/ink'
import {
  finalizeDoodle,
  locate,
  type Note,
  type Point,
  type Rect,
} from '@/core/agent/doodle/location'
import { framesToTimecodeCompact } from '@/core/utils/timeUtils'
import { doodleKeyCode, isDoodleShortcut } from './openDoodle'
import { useInk } from './useInk'
import DoodleBrush from './DoodleBrush.vue'
import { useBrush } from './useBrush'

const props = defineProps<{
  editor: HTMLElement
  board: Board
  source?: HTMLCanvasElement
  failed: boolean
  initialPointer?: Point
  locked: boolean
}>()
const emit = defineEmits<{
  close: []
  retry: []
  finish: [file: Promise<File>, data: DoodleData]
  notice: [message: string]
}>()
const { t } = useAppI18n()
const label = (key: string, params = {}) => t('aiPanel.doodle.' + key, params)
const history = createDoodleHistory()
const { drawing: drawingState, canUndo, canRedo, hasContent } = history
const { layout, view, scale } = props.board
function locationLabel(note: Note) {
  const hit = locate(layout, view, markerCenter(note, layout))
  if (!hit) return label('mode')
  if (hit.region === 'library') return label('library')
  if (hit.region === 'picture')
    return label('picture') + ' · ' + framesToTimecodeCompact(layout.frame)
  const track = layout.rows.find((row) => row.id === hit.trackId)
  return (track?.name || label('timeline')) + ' · ' + framesToTimecodeCompact(hit.frame)
}
const surface = useTemplateRef('surface')
const paper = useTemplateRef('paper')
const live = useTemplateRef('live')
const text = useTemplateRef('text')
const guideKey = 'lightcut:doodle:guide:' + props.board.userId
const guide = ref(true)
try {
  guide.value = !localStorage.getItem(guideKey)
} catch {
  /* 存储被禁用时只在本次关闭。 */
}
function dismiss() {
  guide.value = false
  try {
    localStorage.setItem(guideKey, 'hidden')
  } catch {
    /* 仍可继续标注。 */
  }
  focusSurface()
}

const viewport = ref({ width: innerWidth, height: innerHeight })
const box = computed(() => fit(layout, viewport.value.width, viewport.value.height))
const at = (point: Point) => ({ left: point.x + 'px', top: point.y + 'px' })
const paperStyle = computed(() => ({
  ...at(box.value),
  width: box.value.width + 'px',
  height: box.value.height + 'px',
}))
const panels = useBoardPanels(props, box)
defineExpose({ leave: panels.leave })
function panelStyle(rect: Rect) {
  const { x, y, scale } = box.value
  return {
    ...at({ x: x + rect.x * scale, y: y + rect.y * scale }),
    width: rect.width * scale + 'px',
    height: rect.height * scale + 'px',
  }
}
function center(note: Note) {
  const p = markerCenter(note, layout)
  return { x: box.value.x + p.x * box.value.scale, y: box.value.y + p.y * box.value.scale }
}
function clamp(n: number, max: number) {
  return Math.max(8, Math.min(max - 8, n))
}
function popup(note: Note, editing: boolean) {
  const point = center(note)
  const { width, height } = viewport.value
  const w = editing ? 292 : 220
  const h = editing ? 166 : 80
  const right = point.x + 25
  const left = point.x - w - 25
  if (width < 560 || (right + w > width - 8 && left < 8)) {
    return at({
      x: clamp(point.x - w / 2, width - w),
      y: point.y < height / 2 ? height - h - 10 : 10,
    })
  }
  const x = right + w <= width - 8 ? right : left
  const y = clamp(point.y - h / 2, height - h)
  if (editing) return at({ x, y })
  return {
    ...at({ x: x === left ? point.x - 25 : x, y: y + h / 2 }),
    transform: x === left ? 'translate(-100%, -50%)' : 'translateY(-50%)',
  }
}

const edit = ref<Note>()
const hover = ref<Note>()
let suppressed: number | undefined
const composing = ref(false)
let entered = false
function showNote(note: Note, focused = false) {
  if (!edit.value && !ink.pressed() && (focused || suppressed !== note.id)) hover.value = note
}
function leaveNote(note: Note) {
  if (hover.value?.id === note.id) hover.value = undefined
  if (suppressed === note.id) suppressed = undefined
}
function editNote(note: Note) {
  if (props.locked || edit.value || drawing.value) return
  hover.value = undefined
  edit.value = { ...note }
  nextTick(() => text.value?.focus())
}
function focusSurface() {
  surface.value?.focus({ preventScroll: true })
}
function endEdit() {
  suppressed = edit.value?.id
  composing.value = false
  edit.value = undefined
  focusSurface()
}
function confirm() {
  if (!edit.value?.text.trim() || composing.value) return
  history.updateNote({ ...edit.value })
  endEdit()
}
function removeNote() {
  const current = edit.value
  if (current && drawingState.value.notes.some((note) => note.id === current.id))
    history.updateNote(current, true)
  endEdit()
}
watch(
  () => props.locked,
  (locked) => {
    if (!locked) focusSurface()
  },
)
function step(back: boolean) {
  hover.value = undefined
  history.step(back)
  focusSurface()
}

function redraw() {
  const note = edit.value
  const state = drawingState.value
  const temporary = note && !state.notes.some((saved) => saved.id === note.id)
  paintDrawing(
    paper.value!,
    layout,
    temporary ? { ...state, notes: [...state.notes, note] } : state,
  )
}
watch([drawingState, () => edit.value?.id], redraw)
const brush = useBrush(props.board.userId)
const brushOpen = ref(false)
const ink = useInk(
  live,
  box,
  brush,
  props.initialPointer,
  history.addStroke,
  (point) => editNote({ ...point, id: history.nextId(), text: '' }),
  () => emit('notice', label('moveFirst')),
)
const { drawing } = ink
const panelNames = ['library', 'timeline'] as const
const toolbarWidth = 376
const dragged = ref<Point>()
let grip: (Point & { id: number }) | undefined
const bar = computed(() => {
  const { width, height } = viewport.value
  return {
    x: clamp(dragged.value?.x ?? (width - toolbarWidth) / 2, width - toolbarWidth),
    y: clamp(dragged.value?.y ?? box.value.y + 16, height - 40),
  }
})
const brushAbove = computed(() => {
  const below = viewport.value.height - bar.value.y - 40
  // 两行选项和间距需要约 120px，下方放不下时选空间较大的一侧。
  return below < 120 && bar.value.y > below
})

function drag(event: PointerEvent) {
  if (event.button || ink.pressed()) return
  const el = event.currentTarget as HTMLElement
  el.setPointerCapture(event.pointerId)
  grip = { x: event.clientX - bar.value.x, y: event.clientY - bar.value.y, id: event.pointerId }
}
function moveBar(event: KeyboardEvent) {
  const directions: Record<string, number[]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }
  const direction = directions[event.key]
  if (direction) {
    event.preventDefault()
    dragged.value = { x: bar.value.x + direction[0]! * 12, y: bar.value.y + direction[1]! * 12 }
  }
}
function onDown(event: PointerEvent) {
  brushOpen.value = false
  if (props.locked || edit.value || ink.pressed() || panels.panning()) return
  panels.settle()
  if (event.button === 1 && event.target === live.value) {
    ink.cancel()
    hover.value = undefined
    return panels.start(event)
  }
  if (event.button !== 0) return
  if (event.target === surface.value) {
    event.preventDefault()
    focusSurface()
  }
  if (event.target !== live.value) {
    ink.cancel()
    return
  }
  event.preventDefault()
  focusSurface()
  hover.value = undefined
  ink.begin('pointer', event.timeStamp, event)
}
function wheel(event: WheelEvent) {
  if (props.locked || edit.value || ink.pressed() || grip) return
  panels.wheel(event)
}
function onUp(event: PointerEvent) {
  panels.stop(event)
  ink.finish('pointer', event.timeStamp, event)
}
function onMove(event: PointerEvent) {
  if (panels.move(event)) return
  if (grip?.id === event.pointerId) {
    dragged.value = { x: event.clientX - grip.x, y: event.clientY - grip.y }
    return
  }
  if (!(event.target as Element).closest('.marker')) suppressed = undefined
  ink.move(event)
}
function interrupt(event: PointerEvent) {
  panels.stop(event)
  if (grip?.id === event.pointerId) grip = undefined
  ink.interrupted(event)
}

function retry() {
  focusSurface()
  emit('retry')
}
function finish() {
  if (props.locked || edit.value || ink.pressed() || panels.panning() || !paper.value) return
  if (!hasContent.value) return emit('notice', label('empty'))
  if (props.failed) return retry()
  if (!props.source) return emit('notice', label('loading'))
  emit(
    'finish',
    panels.compose(paper.value),
    finalizeDoodle(layout, view, drawingState.value.notes, props.board.library),
  )
}

function keyDown(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    composing.value ||
    event.keyCode === 229 ||
    props.locked
  )
    return
  const button = event.target instanceof HTMLButtonElement
  if (button && event.repeat && (event.code === 'Space' || event.key === 'Enter')) {
    event.preventDefault()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    if (event.repeat) return
    if (brushOpen.value) {
      brushOpen.value = false
      focusSurface()
    } else if (edit.value) endEdit()
    else if (ink.pressed()) ink.cancel()
    else emit('close')
    return
  }
  if (event.key === 'Enter' && !event.shiftKey && !button) {
    event.preventDefault()
    if (entered || event.repeat || ink.pressed()) return
    entered = true
    if (edit.value) confirm()
    else finish()
    return
  }
  if (edit.value || grip || panels.panning()) return
  if (event.key === 'Tab' && ink.pressed()) event.preventDefault()
  if (isDoodleShortcut(event)) {
    event.preventDefault()
    if (brushOpen.value && surface.value?.querySelector('.brush:hover')) return
    if (!event.repeat) {
      // 画线时工具栏会变为 inert，先接回焦点以确保收到松键事件。
      if (button) focusSurface()
      brushOpen.value = false
      hover.value = undefined
      panels.settle()
      ink.begin('keyboard', event.timeStamp)
    }
    return
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (!event.repeat && !ink.pressed()) step(!event.shiftKey)
  }
}
function keyUp(event: KeyboardEvent) {
  if (event.key === 'Enter') entered = false
  if (event.code === doodleKeyCode) ink.finish('keyboard', event.timeStamp)
}
function reset() {
  panels.stop()
  brushOpen.value = false
  grip = undefined
  entered = false
  ink.cancel()
  viewport.value = { width: innerWidth, height: innerHeight }
}
onMounted(() => {
  for (const canvas of [paper.value!, live.value!]) {
    sizeCanvas(canvas, layout, scale)
  }
  redraw()
  focusSurface()
  window.addEventListener('resize', reset)
  window.addEventListener('blur', reset)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', reset)
  window.removeEventListener('blur', reset)
})
</script>

<style scoped src="./surface.css"></style>

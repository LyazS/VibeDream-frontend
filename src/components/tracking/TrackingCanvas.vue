<template>
  <div
    ref="viewport"
    class="viewport"
    :class="{ selecting: mode, 'is-confirmed': confirmed }"
    @wheel.stop.prevent="wheel"
    @pointerdown="down"
    @pointermove="move"
    @pointerup="up"
    @pointercancel="cancelDrag"
    @lostpointercapture="cancelDrag"
    @auxclick.prevent
  >
    <div class="picture" :style="picture">
      <canvas ref="canvas" :width="source.width" :height="source.height" />
      <canvas
        v-show="mask && !dragBox"
        ref="overlay"
        class="mask"
        :width="source.width"
        :height="source.height"
      />
      <svg :viewBox="'0 0 ' + source.width + ' ' + source.height">
        <path :d="path" vector-effect="non-scaling-stroke" />
        <rect
          v-if="box && !box.every((v, i) => v === candidate?.[i])"
          :x="box[0]"
          :y="box[1]"
          :width="box[2]"
          :height="box[3]"
          :class="{ original: mode }"
          vector-effect="non-scaling-stroke"
        />
        <rect
          v-if="candidate"
          :x="candidate[0]"
          :y="candidate[1]"
          :width="candidate[2]"
          :height="candidate[3]"
          data-handle="move"
          class="candidate"
          vector-effect="non-scaling-stroke"
        />
        <circle
          v-for="(point, index) in dragBox ? [] : points"
          :key="index"
          :cx="point.x"
          :cy="point.y"
          :r="4 / scale"
          :class="{ negative: !point.label }"
          vector-effect="non-scaling-stroke"
        />
        <rect
          v-for="handle in handles"
          :key="handle.key"
          :data-handle="handle.key"
          class="handle"
          :style="{ cursor: handle.key + '-resize' }"
          :width="8 / scale"
          :height="8 / scale"
          :x="handle.x - 4 / scale"
          :y="handle.y - 4 / scale"
          vector-effect="non-scaling-stroke"
        />
      </svg>
    </div>
    <span class="caption">{{ t('upright') }} · {{ Math.round(view.zoom * 100) }}%</span>
    <PreviewResetButton
      v-if="view.zoom !== 1 || view.offsetX || view.offsetY"
      :title="t('reset')"
      @pointerdown.stop
      @click="reset"
    />
  </div>
</template>
<script setup lang="ts">
import { ref, computed, reactive, watch, watchEffect, onMounted, onBeforeUnmount } from 'vue'
import PreviewResetButton from '@/components/base/PreviewResetButton.vue'
import { clamp, screenPointToStagePoint } from '@/core/preview/transformOverlay'
import type { Box, TrackSource } from '@/core/tracking/track'
import type { Sam2PromptPoint } from '@/core/tracking/segment'
import { useTrackingText } from './text'

const props = defineProps<{
  source: TrackSource
  mode: 'box' | 'point' | null
  points: Sam2PromptPoint[]
  mask?: ImageData
  box?: Box
  confirmed: boolean
  candidate?: Box
  path: string
}>()
const emit = defineEmits<{
  ready: [canvas: HTMLCanvasElement]
  select: [box: Box]
  prompt: [point: Sam2PromptPoint]
}>()
const t = useTrackingText()
const viewport = ref<HTMLDivElement>()
const canvas = ref<HTMLCanvasElement>()
const overlay = ref<HTMLCanvasElement>()
const view = reactive({ zoom: 1, offsetX: 0, offsetY: 0 })
const center = reactive({ x: 0, y: 0 })
const fit = computed(
  () => Math.min((2 * center.x) / props.source.width, (2 * center.y) / props.source.height) || 1,
)
const scale = computed(() => fit.value * view.zoom)
const picture = computed(() => ({
  width: props.source.width * scale.value + 'px',
  height: props.source.height * scale.value + 'px',
  transform: 'translate(-50%,-50%) translate(' + view.offsetX + 'px,' + view.offsetY + 'px)',
}))
// Only publish a completed gesture. A cancelled drag leaves the draft untouched.
const dragBox = ref<Box>()
const candidate = computed(() => dragBox.value ?? props.candidate)
const handles = computed(() => {
  if (!candidate.value || !props.mode) return []
  const [x, y, w, h] = candidate.value
  return ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((key) => ({
    key,
    x: x + (key.includes('e') ? w : key.includes('w') ? 0 : w / 2),
    y: y + (key.includes('s') ? h : key.includes('n') ? 0 : h / 2),
  }))
})
let observer: ResizeObserver
onMounted(() => {
  emit('ready', canvas.value!)
  observer = new ResizeObserver(([entry]) => {
    center.x = entry.contentRect.width / 2
    center.y = entry.contentRect.height / 2
  })
  observer.observe(viewport.value!)
})
onBeforeUnmount(() => observer?.disconnect())
watchEffect(() => {
  const ctx = overlay.value?.getContext('2d')
  if (!ctx || !props.mask) return
  ctx.putImageData(props.mask, 0, 0)
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = getComputedStyle(overlay.value!).getPropertyValue(
    props.confirmed ? '--tracking-confirmed' : '--color-accent-primary',
  )
  ctx.fillRect(0, 0, props.source.width, props.source.height)
})
function reset() {
  Object.assign(view, { zoom: 1, offsetX: 0, offsetY: 0 })
}
function local(event: MouseEvent) {
  const rect = viewport.value!.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}
function pixel(event: PointerEvent) {
  const { x, y } = local(event)
  const p = screenPointToStagePoint(x, y, center, view)
  return {
    x: (p.x - center.x) / fit.value + props.source.width / 2,
    y: (p.y - center.y) / fit.value + props.source.height / 2,
  }
}
function wheel(event: WheelEvent) {
  if (drag) return
  if (event.altKey || event.ctrlKey || event.metaKey) {
    const { x, y } = local(event)
    const zoom = clamp(view.zoom * Math.exp(-event.deltaY * 0.005), 0.25, 8)
    view.offsetX += (x - center.x - view.offsetX) * (1 - zoom / view.zoom)
    view.offsetY += (y - center.y - view.offsetY) * (1 - zoom / view.zoom)
    view.zoom = zoom
  } else {
    view.offsetX -= event.deltaX
    view.offsetY -= event.deltaY
  }
}
let drag:
  | {
      id: number
      x: number
      y: number
      clientX: number
      clientY: number
      kind: string
      box?: Box
      moved: boolean
    }
  | undefined
function cancelDrag() {
  drag = undefined
  dragBox.value = undefined
}
watch(() => props.mode, cancelDrag)
function down(event: PointerEvent) {
  if (drag || (event.button !== 1 && (event.button !== 0 || !props.mode))) return
  event.preventDefault()
  const { x, y } = pixel(event)
  const handle = (event.target as SVGElement).dataset.handle
  if (
    event.button !== 1 &&
    !handle &&
    (x < 0 || y < 0 || x >= props.source.width || y >= props.source.height)
  )
    return
  viewport.value!.setPointerCapture(event.pointerId)
  drag = {
    id: event.pointerId,
    x,
    y,
    clientX: event.clientX,
    clientY: event.clientY,
    kind: event.button === 1 ? 'pan' : (handle ?? 'draw'),
    box: props.candidate,
    moved: false,
  }
}
function move(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return
  if (drag.kind === 'pan') {
    view.offsetX += event.clientX - drag.clientX
    view.offsetY += event.clientY - drag.clientY
    drag.clientX = event.clientX
    drag.clientY = event.clientY
    return
  }
  if (!props.mode) return
  if (!drag.moved && Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < 3)
    return
  drag.moved = true
  const { width, height } = props.source
  const p = pixel(event)
  const x = clamp(p.x, 0, width)
  const y = clamp(p.y, 0, height)
  const { kind, box } = drag
  if (kind === 'draw') {
    const w = Math.abs(x - drag.x),
      h = Math.abs(y - drag.y)
    dragBox.value = w >= 2 && h >= 2 ? [Math.min(x, drag.x), Math.min(y, drag.y), w, h] : undefined
  } else if (box) {
    const [left, top, w, h] = box
    if (kind === 'move') {
      dragBox.value = [
        clamp(left + x - drag.x, 0, width - w),
        clamp(top + y - drag.y, 0, height - h),
        w,
        h,
      ]
    } else {
      const x1 = kind.includes('w') ? Math.min(left + w - 2, x) : left
      const y1 = kind.includes('n') ? Math.min(top + h - 2, y) : top
      const x2 = kind.includes('e') ? Math.max(left + 2, x) : left + w
      const y2 = kind.includes('s') ? Math.max(top + 2, y) : top + h
      dragBox.value = [x1, y1, x2 - x1, y2 - y1]
    }
  }
}
function up(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return
  move(event)
  if (dragBox.value && props.mode) {
    emit('select', dragBox.value)
  } else if (
    !drag.moved &&
    (drag.kind === 'draw' || drag.kind === 'move') &&
    props.mode === 'point'
  ) {
    emit('prompt', { x: drag.x, y: drag.y, label: event.altKey || event.shiftKey ? 0 : 1 })
  }
  cancelDrag()
}
</script>
<style scoped>
.viewport {
  --box-color: var(--color-accent-primary);
  position: relative;
  overflow: hidden;
  min-height: 0;
  touch-action: none;
  user-select: none;
  background: var(--color-bg-primary);
  color: var(--color-text-secondary);
}
.viewport.is-confirmed {
  --box-color: var(--tracking-confirmed);
}
.selecting {
  cursor: crosshair;
}
.picture {
  position: absolute;
  left: 50%;
  top: 50%;
}
canvas,
svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.mask {
  opacity: 0.38;
}
svg {
  overflow: visible;
  stroke: var(--box-color);
  fill: none;
  stroke-width: 2;
}
.is-confirmed svg {
  stroke-width: 3;
}
path {
  stroke: var(--color-accent-primary);
  stroke-width: 1.5;
  opacity: 0.85;
}
.original {
  stroke-width: 2;
  stroke-dasharray: 5 4;
  stroke: var(--color-text-secondary);
}
.candidate {
  fill: transparent;
  cursor: move;
}
.handle,
circle {
  fill: var(--box-color);
  stroke: var(--color-text-primary);
  stroke-width: 1;
}
circle {
  pointer-events: none;
}
.negative {
  fill: var(--color-error);
}
.caption {
  pointer-events: none;
  position: absolute;
  top: var(--spacing-sm);
  left: var(--spacing-sm);
  font-size: var(--font-size-sm);
  padding: var(--spacing-xs) var(--spacing-sm);
  background: var(--color-bg-secondary);
  border-radius: var(--border-radius-small);
}
</style>

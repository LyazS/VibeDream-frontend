<template>
  <div class="transport">
    <span class="timecode">{{ formatTime(coordinate(index)) }}</span>
    <div class="controls">
      <HoverButton
        :title="t('prevFrame')"
        :disabled="locked || index === clip.start"
        @click="emit('seek', index - 1)"
        ><component :is="IconComponents.PREV_KEYFRAME" size="18px"
      /></HoverButton>
      <HoverButton :title="t(playing ? 'pause' : 'play')" :disabled="locked" @click="emit('play')"
        ><component :is="playing ? IconComponents.PAUSE : IconComponents.PLAY" size="18px"
      /></HoverButton>
      <HoverButton
        :title="t('nextFrame')"
        :disabled="locked || index === clip.end - 1"
        @click="emit('seek', index + 1)"
        ><component :is="IconComponents.NEXT_KEYFRAME" size="18px"
      /></HoverButton>
    </div>
  </div>
  <div
    ref="strip"
    class="strip"
    :class="{ locked }"
    @pointerdown="down"
    @pointermove="move"
    @pointerup="finish"
    @pointercancel="finish"
    @lostpointercapture="finish"
  >
    <div class="ruler">
      <span v-for="tick in ticks" :key="tick" :style="{ left: percent(tick) }">{{
        formatTime(tick)
      }}</span>
    </div>
    <div
      v-if="bounds.start !== clip.start || bounds.end !== clip.end"
      class="clip-range"
      :style="position(bounds)"
      :title="t('clipBounds')"
    />
    <div class="status">
      <div v-memo="[summary, locked]">
        <i
          v-for="run in summary.runs"
          :key="run.start"
          :class="run.status"
          :style="position(run)"
          :title="t(run.status)"
        />
        <button
          v-for="anchor in summary.anchors"
          :key="anchor"
          type="button"
          class="anchor"
          :style="{ left: center(anchor) }"
          :title="
            t(summary.temporary.has(anchor) ? 'protectedAnchor' : 'jumpAnchor', {
              number: anchor + 1,
            })
          "
          :disabled="locked"
          @pointerdown.stop
          @click.stop="emit('seek', anchor)"
        >
          <span />
        </button>
      </div>
      <i v-for="(span, i) in liveSpans" :key="i" class="processed" :style="position(span)" />
    </div>
    <div class="head" :style="{ left: center(index) }" />
  </div>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue'
import HoverButton from '@/components/base/HoverButton.vue'
import { IconComponents } from '@/constants/iconComponents'
import { timecode, frameAt } from '@/core/tracking/time'
import { framesToTimecodeCompact } from '@/core/utils/timeUtils'
import { clamp } from '@/core/preview/transformOverlay'
import type { Span, summarize } from '@/core/tracking/track'
import { useTrackingText } from './text'
const props = defineProps<{
  /** 跟踪沿用素材 PTS，抠像按固定帧率定位，避免为整份素材分配时间戳表。 */
  times?: Float64Array
  clip: Span
  bounds: Span
  index: number
  playing: boolean
  locked: boolean
  summary: Pick<ReturnType<typeof summarize>, 'runs' | 'anchors' | 'temporary'>
  processed?: Span | Span[]
}>()
const emit = defineEmits<{
  seek: [index: number, dragging?: boolean]
  play: []
}>()
const t = useTrackingText()
const liveSpans = computed(() => {
  const spans = props.processed
  return !spans ? [] : Array.isArray(spans) ? spans : [spans]
})
// 跟踪用素材时间戳（微秒），蒙版直接用原素材的整数帧号，刻度与拖动共用同一坐标系。
const coordinate = (i: number) => (props.times ? props.times[i] : i)
const formatTime = (value: number) =>
  props.times ? timecode(value) : framesToTimecodeCompact(value)
const start = computed(() => coordinate(props.clip.start))
const duration = computed(() => coordinate(props.clip.end) - start.value)
const strip = ref<HTMLDivElement>()
const ticks = computed(() => {
  const length = Math.min(8, props.clip.end - props.clip.start)
  return Array.from({ length }, (_, i) => {
    const offset = (duration.value * i) / length
    return start.value + (props.times ? offset : Math.floor(offset))
  })
})
const percent = (value: number) => (100 * (value - start.value)) / duration.value + '%'
const center = (i: number) => percent((coordinate(i) + coordinate(i + 1)) / 2)
const position = (span: Span) => ({
  left: percent(coordinate(span.start)),
  width: (100 * (coordinate(span.end) - coordinate(span.start))) / duration.value + '%',
})

let drag: { id: number; index?: number } | undefined
function down(event: PointerEvent) {
  if (drag || props.locked || event.button !== 0) return
  strip.value!.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId }
  move(event)
}
function finish(event: PointerEvent) {
  if (drag?.id !== event.pointerId) return
  const { index } = drag
  drag = undefined
  if (!props.locked && index !== undefined) emit('seek', index)
}
function move(event: PointerEvent) {
  if (drag?.id !== event.pointerId || props.locked) return
  const bounds = strip.value!.getBoundingClientRect()
  const fraction = clamp((event.clientX - bounds.left) / bounds.width, 0, 1)
  const { start: first, end } = props.clip
  const index = props.times
    ? frameAt(
        props.times,
        start.value + Math.min(duration.value - 1, Math.floor(fraction * duration.value)),
      )
    : Math.min(end - 1, first + Math.floor(fraction * (end - first)))
  if (drag.index === index) return
  drag.index = index
  emit('seek', index, true)
}
</script>
<style scoped>
.transport {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  column-gap: var(--spacing-sm);
  align-items: center;
  font-size: var(--font-size-sm);
  font-variant-numeric: tabular-nums;
  padding: var(--spacing-sm) 0;
  color: var(--color-text-secondary);
}
.controls {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
}
.timecode {
  justify-self: start;
}
.strip {
  position: relative;
  touch-action: none;
  overflow: visible;
  cursor: pointer;
  user-select: none;
}
.ruler {
  position: relative;
  overflow: hidden;
  height: 20px;
  font-size: var(--font-size-xs);
  color: var(--color-text-tertiary);
}
.ruler span {
  position: absolute;
  border-left: 1px solid var(--color-border-secondary);
  padding-left: var(--spacing-xs);
}
.clip-range {
  position: absolute;
  bottom: 0;
  height: 4px;
  box-sizing: border-box;
  border: 1px solid var(--color-text-secondary);
  border-top: none;
}
.status {
  position: relative;
  height: 12px;
  background: var(--color-bg-quaternary);
  margin-bottom: var(--spacing-xs);
}
.status i {
  position: absolute;
  height: 100%;
  background: var(--color-success);
}
.status .processed {
  background: var(--color-info);
}
.status .empty {
  background: none;
}
.status .confirmed {
  background: var(--tracking-confirmed);
}
.status .review {
  background: repeating-linear-gradient(
    120deg,
    var(--color-warning) 0 3px,
    var(--color-warning-alpha) 3px 6px
  );
}
.anchor {
  position: absolute;
  z-index: 1;
  top: 50%;
  transform: translate(-50%, -50%);
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.anchor span {
  box-sizing: border-box;
  width: 10px;
  height: 10px;
  transform: rotate(45deg);
  background: #fff;
  border: 1px solid #000;
}
.anchor:enabled:hover span,
.anchor:focus-visible span {
  transform: rotate(45deg) scale(1.15);
}
.strip.locked,
.anchor:disabled {
  cursor: default;
}
.head {
  pointer-events: none;
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 2px solid var(--color-text-primary);
}
.head:before {
  content: '';
  position: absolute;
  left: -6px;
  border: 5px solid transparent;
  border-top: 8px solid var(--color-text-primary);
}
</style>

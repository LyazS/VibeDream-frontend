<template>
  <div ref="section" class="binding">
    <div
      class="dropzone"
      :class="[drag, { filled: source }]"
      @dragover.prevent.stop="over"
      @dragleave="leave"
      @drop.prevent.stop="drop"
    >
      <template v-if="source">
        <div v-if="media" class="thumb">
          <MediaItemThumbnail :media-id="media.id" compact />
        </div>
        <div
          class="detail"
          :title="[media?.name, trackName, sourceDetail].filter(Boolean).join(' · ')"
        >
          <div class="name">{{ media?.name ?? t('dropVideo') }}</div>
          <small v-if="sourceClip">{{ sourceDetail }}</small>
        </div>
        <button
          type="button"
          class="remove"
          :title="t('removeSource')"
          :aria-label="t('removeSource')"
          @click="emit('change', undefined)"
        >
          <component :is="IconComponents.CLOSE" size="16" aria-hidden="true" />
        </button>
      </template>
      <template v-else>
        <component :is="IconComponents.VIDEO" size="18" aria-hidden="true" />
        <span>{{ t('dropVideo') }}</span>
      </template>
    </div>
    <div v-if="source && sourceClip && media" class="field">
      <span>{{ t('trajectory') }}</span>
      <NSelect
        :aria-label="t('trajectory')"
        size="small"
        :theme-overrides="selectTheme"
        :value="selected?.id ?? null"
        :options="options"
        :disabled="!matches.size"
        :placeholder="t('chooseTrack')"
        @update:value="selectTrack"
      />
    </div>
    <template v-if="source && sourceClip && media">
      <template v-for="key in sliders" :key="key">
        <label v-if="clip && key === 'sizeSmoothing'" class="size-toggle">
          <input
            type="checkbox"
            :checked="!!clip.motionFollow?.followSize"
            :disabled="!selected"
            @change="toggleSize"
          />
          {{ t('followSize') }}
        </label>
        <label class="field slider" :class="{ disabled: disabled(key) }">
          <span>{{ t(key) }}</span>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            :aria-label="t(key)"
            :disabled="disabled(key)"
            :value="values[key]"
            :aria-valuetext="values[key] + '%'"
            @keydown="cancelled = false"
            @pointerdown="begin"
            @pointercancel="cancel"
            @input="preview(key, $event)"
            @change="finish(key, $event)"
          />
          <output>{{ values[key] }}%</output>
        </label>
      </template>
    </template>
    <small v-if="drag === 'reject'" class="message warning">{{ t(invalidSource) }}</small>
    <small
      v-else-if="source && notice && (effect || notice !== 'gap')"
      class="message"
      role="status"
      :class="{ warning: !busy }"
    >
      <component
        :is="busy ? IconComponents.TIME : IconComponents.WARNING"
        size="14"
        aria-hidden="true"
      />
      <span>{{ t(notice) }}</span>
      <button
        v-if="notice === 'unavailable' || notice === 'smoothingFailed'"
        type="button"
        @click="retry"
      >
        {{ t('retry') }}
      </button>
    </small>
  </div>
</template>

<script setup lang="ts">
import { computed, shallowRef, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { IconComponents } from '@/constants/iconComponents'
import { NSelect } from 'naive-ui'
import MediaItemThumbnail from '@/components/panels/MediaItemThumbnail.vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { strengths, type SmoothingSettings } from '@/core/tracking/smoothingConfig'
import { isMotionSource, sizeReference, type MotionFollow } from '@/core/tracking/motionFollow'
import { clipSpan } from '@/core/tracking/track'
import {
  trackIntersectsClip,
  retryFailedTracks,
  smoothingStatus,
  waitTrackingIndex,
} from '@/core/tracking/trackCache'
import { DropTargetType } from '@/core/types/drag'
import { framesToTimecodeCompact as time } from '@/core/utils/timeUtils'
import { planEffectSlots } from '@/core/webgl2/utils/EffectSlotPlan'
import { useTrackingText } from './text'

import type { CustomEffectTimelineItemData, SubjectTrackBinding } from '@/core/custom-effects/types'
import { effectPreviewFrame } from '@/core/custom-effects/timing'
import { timelineFrameToSourceFrame } from '@/core/utils/timelineMarkerUtils'

const section = ref<HTMLElement>()
const selectTheme = {
  peers: {
    InternalSelection: {
      fontSizeSmall: '12px',
      borderRadius: '6px',
      color: 'var(--color-bg-primary)',
      border: '1px solid rgb(255 255 255 / 9%)',
      borderHover: '1px solid rgb(255 255 255 / 22%)',
      borderFocus: '1px solid var(--color-primary)',
      boxShadowFocus: 'none',
    },
  },
}
const props = defineProps<{
  source?: SubjectTrackBinding
  clip?: UnifiedTimelineItemData
  effect?: CustomEffectTimelineItemData
  paramKey?: string
}>()
const emit = defineEmits<{
  change: [value: SubjectTrackBinding | undefined]
  motion: [value: MotionFollow]
}>()
const store = useUnifiedStore()
const t = useTrackingText()
const source = computed(() => (props.clip ? props.clip.motionFollow?.source : props.source))
const invalidSource = computed(() => (props.effect ? 'effectInvalidSource' : 'invalidSource'))
const sourceClip = computed(() => {
  const binding = source.value
  if (!binding) return undefined
  const item = store.getTimelineItem(binding.clipId)
  return isMotionSource(item, binding) ? item : undefined
})
const trackName = computed(() => sourceClip.value && store.getTrack(sourceClip.value.trackId)?.name)
const sourceDetail = computed(() => {
  const item = sourceClip.value
  if (!item) return ''
  const range = item.timeRange
  return time(range.timelineStartTime) + ' – ' + time(range.timelineEndTime)
})
const media = computed(() => sourceClip.value && store.getMediaItem(sourceClip.value.mediaItemId))
const tracks = computed(() => media.value?.metadata?.subjectTracks ?? [])
const selected = computed(() =>
  tracks.value.find((track) => track.id === source.value?.subjectTrackId),
)
const span = computed(() => sourceClip.value && clipSpan(sourceClip.value.timeRange))
const matches = ref(new Set<string>())
const failed = ref(new Set<string>())
const reading = ref(false)
const reload = ref(0)

// The source may be trimmed into a hole in a sparse track. Check real runs before listing it.
watch(
  [span, tracks, reload],
  async ([range, list], _, cleanup) => {
    let stale = false
    cleanup(() => {
      stale = true
    })
    matches.value.clear()
    failed.value.clear()
    reading.value = false
    const asset = media.value
    if (!asset || !range) return
    reading.value = true
    for (const track of list) {
      try {
        const match = await trackIntersectsClip(asset, track, range)
        if (stale) return
        if (match) matches.value.add(track.id)
      } catch {
        if (stale) return
        failed.value.add(track.id)
      }
    }
    reading.value = false
  },
  { immediate: true },
)

// 面板只在选中轨迹变化时等待一次索引，播放时直接按素材帧查询。
const index = shallowRef<Awaited<ReturnType<typeof waitTrackingIndex>>>()
const indexFailed = ref(false)
watch(
  [media, selected, () => selected.value?.dataHash, reload],
  async ([asset, track], _, cleanup) => {
    let stale = false
    cleanup(() => {
      stale = true
    })
    index.value = undefined
    indexFailed.value = false
    if (!asset || !track) return
    try {
      const result = await waitTrackingIndex(asset, track)
      if (!stale) index.value = result
    } catch {
      if (!stale) indexFailed.value = true
    }
  },
  { immediate: true },
)

const options = computed(() =>
  tracks.value
    .filter((track) => matches.value.has(track.id) || track === selected.value)
    .map((track) => ({
      label: track.name,
      value: track.id,
      disabled: !matches.value.has(track.id),
    })),
)

const notice = computed(() => {
  if (!source.value) return
  if (!media.value || !sourceClip.value) return 'missingSource'
  if (source.value?.subjectTrackId && !selected.value)
    return props.effect ? 'effectMissingTrack' : 'missingTrack'
  if (
    indexFailed.value ||
    (failed.value.size && (!selected.value || failed.value.has(selected.value.id)))
  )
    return 'unavailable'
  if (reading.value && !options.value.length) return 'loadingTrack'
  if (!reading.value && !matches.value.size && !selected.value) return 'noTracks'
  if (!selected.value) return
  if (props.effect) {
    if (!index.value) return 'loadingTrack'
    const frame = effectPreviewFrame(
      store.currentFrame,
      props.effect,
      store.isPlaying,
      (id) => store.getTrack(id)?.isVisible === true,
    )
    const at = timelineFrameToSourceFrame(sourceClip.value, frame)
    if (at === undefined || !index.value.boxAt(at)) return 'effectGap'
    if (!media.value.runtime.bunny?.bunnyMedia?.width) return 'loadingTrack'
    if (values.value.positionSmoothing || values.value.sizeSmoothing) {
      const status = smoothingStatus(media.value, selected.value)
      if (status) return status
    }
    if (index.value.needsReview(at)) return 'review'
    return
  }
  if (!props.clip) return
  if (
    store.customEffectItems.length &&
    planEffectSlots({
      currentFrame: store.currentFrame,
      effectItems: store.customEffectItems,
      isTrackVisible: (id) => store.getTrack(id)?.isVisible !== false,
      getSlotParamKeys: (effect) => effect.runtime.slotParamKeys ?? [],
      getTimelineItem: store.getTimelineItem,
    }).takeoverItemIds.has(props.clip.id)
  )
    return 'effectTakeover'
  if (
    props.clip.motionFollow?.followSize &&
    index.value &&
    sizeReference(
      props.clip,
      sourceClip.value,
      index.value,
      props.clip.motionFollow.sizeReferenceFrame,
    ) === undefined
  )
    return 'noReference'
  return props.clip.runtime.motion?.status
})

const busy = computed(() => notice.value === 'loadingTrack' || notice.value === 'smoothing')
defineExpose({ notice })

const sliders = ['positionSmoothing', 'sizeSmoothing'] as const
type Slider = (typeof sliders)[number]
const draft = shallowRef<SmoothingSettings>()
const values = computed(() => draft.value ?? strengths(props.clip?.motionFollow ?? props.source!))
function disabled(key: Slider) {
  return (
    !selected.value ||
    (key === 'sizeSmoothing' && !!props.clip && !props.clip.motionFollow?.followSize)
  )
}

// Preview overlays never enter project snapshots, history, or an in-progress export.
let clearOverlay: (() => void) | undefined
let activeInput: HTMLInputElement | undefined
let cancelled = false
function begin(event: Event) {
  cancelled = false
  activeInput = event.target as HTMLInputElement
}
function preview(key: Slider, event: Event) {
  const input = event.target as HTMLInputElement
  if (cancelled) {
    input.value = String(values.value[key])
    return
  }
  activeInput = input
  const settings = { ...values.value, [key]: input.valueAsNumber }
  draft.value = settings
  const clip = props.clip
  const effect = props.effect
  if (clip) {
    clip.runtime.smoothingPreview = settings
    clearOverlay = () => {
      clip.runtime.smoothingPreview = undefined
    }
  } else if (effect && props.paramKey) {
    effect.runtime.smoothingPreview = { key: props.paramKey, settings }
    clearOverlay = () => {
      effect.runtime.smoothingPreview = undefined
    }
  }
}
function clear() {
  clearOverlay?.()
  clearOverlay = undefined
  activeInput = undefined
  draft.value = undefined
}
function cancel() {
  if (!activeInput) return
  cancelled = true
  clear()
}
function escape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !activeInput) return
  event.preventDefault()
  event.stopPropagation()
  cancel()
}
function finish(key: Slider, event: Event) {
  const input = event.target as HTMLInputElement
  const next = { ...values.value, [key]: input.valueAsNumber }
  clear()
  if (cancelled || disabled(key)) {
    input.value = String(values.value[key])
    cancelled = false
    return
  }
  if (values.value[key] === next[key]) return
  if (props.clip?.motionFollow) emit('motion', { ...props.clip.motionFollow, ...next })
  else if (source.value) emit('change', { ...source.value, ...next })
}
function toggleSize(event: Event) {
  const follow = props.clip?.motionFollow
  if (follow)
    emit('motion', {
      ...follow,
      followSize: (event.target as HTMLInputElement).checked,
      sizeReferenceFrame: undefined,
    })
}
watch([() => props.clip, () => props.effect, source], clear)
onMounted(() => {
  window.addEventListener('keydown', escape, true)
  window.addEventListener('pointerup', endPointer, true)
  window.addEventListener('blur', cancel)
})
function endPointer() {
  cancelled = false
  if (!draft.value) activeInput = undefined
}
onBeforeUnmount(() => {
  clear()
  window.removeEventListener('keydown', escape, true)
  window.removeEventListener('pointerup', endPointer, true)
  window.removeEventListener('blur', cancel)
})

watch(notice, (value) => {
  if (
    value === 'effectMissingTrack' ||
    value === 'missingTrack' ||
    value === 'missingSource' ||
    value === 'unavailable'
  )
    void reveal()
})

async function reveal() {
  await nextTick()
  section.value?.scrollIntoView({ block: 'nearest' })
}
function selectTrack(subjectTrackId: string) {
  if (
    !source.value ||
    subjectTrackId === source.value.subjectTrackId ||
    !matches.value.has(subjectTrackId)
  )
    return
  const next = { ...source.value, subjectTrackId }
  if (props.clip?.motionFollow)
    emit('motion', { ...props.clip.motionFollow, source: next, sizeReferenceFrame: undefined })
  else if (props.source) emit('change', { ...props.source, subjectTrackId })
}
function retry() {
  if (media.value) retryFailedTracks(media.value)
  reload.value++
}

const drag = ref<'accept' | 'reject' | ''>('')
const target = computed(() =>
  props.effect
    ? ({
        targetType: DropTargetType.EFFECT_SUBJECT_TRACK,
        targetId: props.effect.id,
        paramKey: props.paramKey!,
      } as const)
    : ({ targetType: DropTargetType.MOTION_FOLLOW, targetId: props.clip!.id } as const),
)
function leave(event: DragEvent) {
  if (
    event.relatedTarget instanceof Node &&
    (event.currentTarget as HTMLElement).contains(event.relatedTarget)
  )
    return
  reset()
}
function reset() {
  drag.value = ''
}
function over(event: DragEvent) {
  drag.value = store.handleDragOver(event, target.value) ? 'accept' : 'reject'
}
async function drop(event: DragEvent) {
  reset()
  const result = await store.handleDrop(event, target.value)
  if (!result.success) store.messageWarning(t(invalidSource.value))
  else await reveal()
}
onMounted(() => window.addEventListener('dragend', reset))
onBeforeUnmount(() => window.removeEventListener('dragend', reset))
</script>

<style scoped>
.binding {
  color: var(--color-text-secondary);
  font-size: var(--font-size-base);
}
.dropzone,
.field,
.message {
  display: flex;
  align-items: center;
  gap: var(--spacing-md);
}
button:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}
.binding {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--spacing-md);
}
.dropzone {
  min-height: 56px;
  justify-content: center;
  text-align: center;
  padding: 7px;
  border: 1px dashed var(--color-border-secondary);
  border-radius: 10px;
  color: var(--color-text-tertiary);
  background: color-mix(in srgb, var(--color-bg-primary) 46%, transparent);
  transition:
    border-color 150ms,
    background-color 150ms,
    box-shadow 150ms;
}
.filled {
  text-align: start;
  border: 0;
  padding: 6px 2px 6px 6px;
  min-height: 52px;
  background: var(--color-bg-tertiary);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 7%);
}
.dropzone.accept,
.dropzone.reject {
  border-color: transparent;
  color: var(--tone);
  box-shadow: inset 0 0 0 1px var(--tone);
  background: color-mix(in srgb, var(--tone) 10%, var(--color-bg-secondary));
}
.accept {
  --tone: var(--color-primary);
}
.reject {
  --tone: var(--color-accent-error);
}
.detail {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 2px;
  line-height: 1.4;
}
.detail > * {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.name {
  color: var(--color-text-primary);
  font-weight: 500;
}
small {
  font-size: var(--font-size-sm);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-tertiary);
}
.thumb {
  flex: 0 1 52px;
  min-width: 36px;
  height: 40px;
  border-radius: 4px;
  overflow: hidden;
  pointer-events: none;
  outline: 1px solid rgb(255 255 255 / 10%);
  outline-offset: -1px;
}
.thumb :deep(.thumbnail-image) {
  object-fit: cover;
}
.thumb :deep(.duration-badge) {
  display: none;
}
.field {
  color: var(--color-text-tertiary);
  min-height: 40px;
  gap: var(--spacing-sm);
}
.field > span {
  flex: 0 0 60px;
}
.size-toggle {
  display: flex;
  gap: var(--spacing-sm);
  min-height: 28px;
  align-items: center;
}
.slider {
  min-height: 28px;
}
.slider input {
  min-width: 0;
  flex: 1;
}
.slider output {
  min-width: 4ch;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.slider.disabled,
.size-toggle:has(:disabled) {
  opacity: 0.52;
}
input {
  margin: 0;
  accent-color: var(--color-primary);
}
input:enabled {
  cursor: pointer;
}
.size-toggle input {
  appearance: none;
  width: 15px;
  height: 15px;
  border: 1px solid var(--color-border-secondary);
  border-radius: 4px;
  background: var(--color-bg-primary);
}
.size-toggle input:checked {
  background: var(--color-primary);
  border-color: transparent;
}
.size-toggle input:checked::after {
  content: '';
  display: block;
  margin: 1px 4px;
  width: 4px;
  height: 8px;
  transform: rotate(45deg);
  border: solid white;
  border-width: 0 1.5px 1.5px 0;
}
.message {
  gap: 6px;
  align-items: flex-start;
  text-wrap: pretty;
  line-height: 1.5;
}
.message svg {
  flex: none;
  margin-top: 1px;
}
.warning {
  color: color-mix(in srgb, var(--color-status-pending) 75%, white);
}
button {
  display: grid;
  place-items: center;
  min-width: 40px;
  min-height: 40px;
  border: none;
  background: transparent;
  color: var(--color-text-tertiary);
  font: inherit;
  cursor: pointer;
  transition:
    color 150ms,
    scale 150ms;
}
.remove svg {
  padding: 4px;
  box-sizing: content-box;
  border-radius: 50%;
  transition: background-color 150ms;
}
button:hover {
  color: var(--color-text-primary);
}
button:hover svg {
  background: rgb(255 255 255 / 9%);
}
button:active {
  scale: 0.96;
}
@media (prefers-reduced-motion: reduce) {
  .binding * {
    transition: none;
  }
}
</style>

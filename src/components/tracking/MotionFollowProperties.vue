<template>
  <section ref="section" class="property-section motion-follow">
    <label class="toggle">
      <input type="checkbox" :checked="!!follow?.enabled" @change="toggle" />
      <span class="check"
        ><component :is="IconComponents.CHECK" size="13" aria-hidden="true"
      /></span>
      {{ t('follow') }}
      <span v-if="follow?.enabled && notice === 'gap'" class="gap" :title="t('gap')">{{
        t('gapShort')
      }}</span>
      <span
        v-else-if="follow?.enabled && selected && !notice && clip.runtime.motion?.origin"
        class="live"
        >{{ t('following') }}</span
      >
    </label>
    <Transition name="reveal">
      <div v-if="follow?.enabled" class="binding">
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
              @click="commit({ enabled: true })"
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
            :disabled="!options.length"
            :placeholder="t('chooseTrack')"
            @update:value="selectTrack"
          />
        </div>
        <small v-if="drag === 'reject'" class="message warning">{{ t('invalidSource') }}</small>
        <small
          v-else-if="source && notice && notice !== 'gap'"
          class="message"
          role="status"
          :class="{ warning: notice !== 'loadingTrack' }"
        >
          <component
            :is="notice === 'loadingTrack' ? IconComponents.TIME : IconComponents.WARNING"
            size="14"
            aria-hidden="true"
          />
          <span>{{ t(notice) }}</span>
          <button v-if="notice === 'unavailable'" type="button" @click="retry">
            {{ t('retry') }}
          </button>
        </small>
      </div>
    </Transition>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { IconComponents } from '@/constants/iconComponents'
import { NSelect } from 'naive-ui'
import MediaItemThumbnail from '@/components/panels/MediaItemThumbnail.vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { isMotionSource, type MotionFollow } from '@/core/tracking/motionFollow'
import { clipSpan, intersects } from '@/core/tracking/track'
import { retryFailedTracks, waitTrackingIndex } from '@/core/tracking/trackCache'
import { DropTargetType } from '@/core/types/drag'
import { framesToTimecodeCompact as time } from '@/core/utils/timeUtils'
import { planEffectSlots } from '@/core/webgl2/utils/EffectSlotPlan'
import { useTrackingText } from './text'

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
const props = defineProps<{ clip: UnifiedTimelineItemData }>()
const store = useUnifiedStore()
const t = useTrackingText()
const follow = computed(() => props.clip.motionFollow)
const source = computed(() => follow.value?.source)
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
  [span, tracks, () => follow.value?.enabled, reload],
  async ([range, list, enabled], _, cleanup) => {
    let stale = false
    cleanup(() => {
      stale = true
    })
    matches.value.clear()
    failed.value.clear()
    reading.value = false
    const asset = media.value
    if (!enabled || !asset || !range) return
    reading.value = true
    for (const track of list) {
      if (!intersects(range, track)) continue
      if (range.start <= track.start && range.end >= track.end) {
        matches.value.add(track.id)
        continue
      }
      try {
        const { intervals } = await waitTrackingIndex(asset, track)
        if (stale) return
        if (intervals.some((run) => intersects(range, run))) matches.value.add(track.id)
      } catch {
        if (stale) return
        failed.value.add(track.id)
      }
    }
    reading.value = false
  },
  { immediate: true },
)

const options = computed(() =>
  tracks.value
    .filter((track) => matches.value.has(track.id) || track === selected.value)
    .map((track) => ({ label: track.name, value: track.id })),
)

const notice = computed(() => {
  if (!follow.value?.enabled || !source.value) return
  if (!media.value || !sourceClip.value) return 'missingSource'
  if (source.value?.subjectTrackId && !selected.value) return 'missingTrack'
  if (failed.value.size && (!selected.value || failed.value.has(selected.value.id)))
    return 'unavailable'
  if (!reading.value && !options.value.length) return 'noTracks'
  if (!selected.value) return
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
  return props.clip.runtime.motion?.status
})

watch(notice, (value) => {
  if (value === 'missingTrack' || value === 'missingSource' || value === 'unavailable')
    void reveal()
})

function commit(next: MotionFollow) {
  return store.setMotionFollowWithHistory(props.clip.id, next)
}
async function reveal() {
  await nextTick()
  section.value?.scrollIntoView({ block: 'nearest' })
}
async function toggle(event: Event) {
  const enabled = (event.target as HTMLInputElement).checked
  await commit({ ...follow.value, enabled })
  if (enabled) await reveal()
}
function selectTrack(subjectTrackId: string) {
  if (source.value) void commit({ enabled: true, source: { ...source.value, subjectTrackId } })
}
function retry() {
  if (media.value) retryFailedTracks(media.value)
  reload.value++
}

const drag = ref<'accept' | 'reject' | ''>('')
const target = { targetType: DropTargetType.MOTION_FOLLOW, targetId: props.clip.id } as const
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
  drag.value = store.handleDragOver(event, target) ? 'accept' : 'reject'
}
async function drop(event: DragEvent) {
  reset()
  const result = await store.handleDrop(event, target)
  if (!result.success) store.messageWarning(t('invalidSource'))
  else await reveal()
}
onMounted(() => window.addEventListener('dragend', reset))
onBeforeUnmount(() => window.removeEventListener('dragend', reset))
</script>

<style scoped>
.motion-follow {
  border-top: 1px solid var(--color-bg-quaternary);
  color: var(--color-text-secondary);
  font-size: var(--font-size-base);
  -webkit-font-smoothing: antialiased;
  scroll-margin-bottom: var(--spacing-lg);
}
.toggle,
.dropzone,
.field,
.live,
.message {
  display: flex;
  align-items: center;
  gap: var(--spacing-md);
}
.toggle {
  position: relative;
  min-height: 40px;
  font-weight: 500;
  cursor: pointer;
}
.toggle input {
  position: absolute;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}
.check {
  display: grid;
  place-items: center;
  width: 15px;
  height: 15px;
  border-radius: 4px;
  background: var(--color-bg-primary);
  box-shadow: inset 0 0 0 1px var(--color-border-secondary);
  transition:
    background-color 150ms,
    box-shadow 150ms,
    scale 150ms;
}
.toggle:hover .check {
  box-shadow: inset 0 0 0 1px var(--color-border-hover);
}
.toggle input:checked + .check {
  background: var(--color-primary);
  box-shadow: none;
  color: white;
}
.check svg {
  opacity: 0;
  scale: 0.25;
  filter: blur(4px);
  transition:
    opacity 150ms,
    scale 150ms,
    filter 150ms;
}
.toggle input:checked + .check svg {
  opacity: 1;
  scale: 1;
  filter: blur(0);
}
.toggle input:focus-visible + .check,
button:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}
.live {
  margin-left: auto;
  font-size: var(--font-size-sm);
  color: color-mix(in srgb, var(--color-primary) 70%, white);
  gap: 5px;
}
.gap {
  margin-left: auto;
  color: var(--color-text-tertiary);
  font-size: var(--font-size-sm);
  font-variant-numeric: tabular-nums;
}
.live::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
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
button:active,
.toggle:active .check {
  scale: 0.96;
}
.reveal-enter-active,
.reveal-leave-active {
  transition:
    opacity 150ms,
    transform 150ms ease-out;
}
.reveal-enter-from,
.reveal-leave-to {
  opacity: 0;
  transform: translateY(-3px);
}
@media (prefers-reduced-motion: reduce) {
  .motion-follow * {
    transition: none;
  }
}
</style>

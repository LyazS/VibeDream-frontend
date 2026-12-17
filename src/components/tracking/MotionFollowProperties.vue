<template>
  <section ref="section" class="property-section motion-follow">
    <label class="toggle">
      <input type="checkbox" :checked="!!follow?.enabled" @change="toggle" />
      <span class="check"
        ><component :is="IconComponents.CHECK" size="13" aria-hidden="true"
      /></span>
      {{ t('follow') }}
      <span v-if="follow?.enabled && field?.notice === 'gap'" class="gap" :title="t('gap')">{{
        t('gapShort')
      }}</span>
      <span
        v-else-if="follow?.enabled && !field?.notice && clip.runtime.motion?.origin"
        class="live"
        >{{ t('following') }}</span
      >
    </label>
    <Transition name="reveal">
      <SubjectTrackField
        ref="field"
        v-if="follow?.enabled"
        :clip="clip"
        @change="
          commit({ ...follow, enabled: true, source: undefined, sizeReferenceUs: undefined })
        "
        @motion="commit"
      />
    </Transition>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { IconComponents } from '@/constants/iconComponents'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { INITIAL_SMOOTHING } from '@/core/tracking/smoothingConfig'
import { waitTrackingIndex } from '@/core/tracking/trackCache'
import { sizeReference, type MotionFollow } from '@/core/tracking/motionFollow'
import { useTrackingText } from './text'
import SubjectTrackField from './SubjectTrackField.vue'
const section = ref<HTMLElement>()
const field = ref<InstanceType<typeof SubjectTrackField>>()
const props = defineProps<{ clip: UnifiedTimelineItemData }>()
const store = useUnifiedStore()
const t = useTrackingText()
const follow = computed(() => props.clip.motionFollow)
async function commit(next: MotionFollow) {
  const clip = props.clip
  const before = clip.motionFollow
  const source = next.source && store.getTimelineItem(next.source.clipId)
  const media = source && store.getMediaItem(source.mediaItemId)
  const track = media?.metadata?.subjectTracks?.find((t) => t.id === next.source?.subjectTrackId)
  if (
    next.followSize &&
    source &&
    media &&
    track &&
    (!before?.followSize ||
      before.source?.clipId !== source.id ||
      before.source?.subjectTrackId !== track.id)
  ) {
    const preferred = store.currentFrame
    const index = await waitTrackingIndex(media, track).catch(() => undefined)
    if (clip !== props.clip || clip.motionFollow !== before) return
    if (index) next.sizeReferenceUs = sizeReference(clip, source, index, undefined, preferred)
  }
  return store.setMotionFollowWithHistory(clip.id, next)
}
async function reveal() {
  await nextTick()
  section.value?.scrollIntoView({ block: 'nearest' })
}
async function toggle(event: Event) {
  const enabled = (event.target as HTMLInputElement).checked
  await commit(
    follow.value
      ? { ...follow.value, enabled }
      : { ...INITIAL_SMOOTHING, followSize: false, enabled },
  )
  if (enabled) await reveal()
}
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
.live {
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
.toggle input:focus-visible + .check {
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

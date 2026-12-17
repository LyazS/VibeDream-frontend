<template>
  <section class="property-section">
    <h4 class="row">
      <span class="grow">{{ t('tracks') }} · {{ visibleCount }}</span>
      <HoverButton
        variant="small"
        :disabled="opening || !source || !clip.runtime.clipRuntime"
        @click="open()"
      >
        <component :is="IconComponents.ADD" size="14px" />{{ t('add') }}
      </HoverButton>
    </h4>
    <div v-if="reading" class="secondary">{{ t('reading') }}</div>
    <div v-for="{ track, summary, unavailable, status } in rows" :key="track.id" class="entry">
      <button
        type="button"
        class="track-card"
        :aria-label="t(unavailable ? 'restart' : 'edit') + ' ' + track.name"
        :aria-describedby="'track-info-' + track.id"
        :disabled="opening || !source || !clip.runtime.clipRuntime"
        @click="open(track, unavailable)"
      >
        <span class="surface">
          <span class="row">
            <span :id="'track-name-' + track.id" class="grow track-name" :title="track.name">
              {{ track.name }}
            </span>
            <span v-if="unavailable" class="warn">{{ t('restart') }}</span>
            <span v-else class="secondary" :class="{ warn: status === 'review' }">{{
              t(status)
            }}</span>
          </span>
          <span :id="'track-info-' + track.id" class="secondary">
            <span v-if="unavailable" class="warn">{{ t('unavailable') }}</span>
            <template v-else-if="summary">
              {{ time(summary.startUs) }} – {{ time(summary.endUs) }}
            </template>
          </span>
        </span>
      </button>
      <button
        type="button"
        class="delete"
        :aria-describedby="'track-name-' + track.id"
        :data-confirming="deleting?.track === track || undefined"
        :disabled="opening || !source || (deleting?.track === track && !intervals && !unavailable)"
        @click="deleteTrack(track, $event)"
        @keydown.esc.stop="deleting = undefined"
        @keydown.tab="deleting = undefined"
      >
        <span>{{ t(deleting?.track === track ? 'confirmDelete' : 'delete') }}</span>
      </button>
      <HoverButton v-if="unavailable" variant="small" :disabled="opening" @click="open(track)">{{
        t('retry')
      }}</HoverButton>
      <div v-if="deleting?.track === track" class="warn" role="status">
        {{
          affected === undefined
            ? t('deleteWarning')
            : t(affected === 1 ? 'deleteSingle' : 'deleteImpact', { count: affected })
        }}
      </div>
      <div v-if="deleting?.track === track && followerCount" class="warn">
        {{ t('deleteFollowers', { count: followerCount }) }}
      </div>
    </div>
    <p v-if="error" class="warn">{{ t('saveError') }}</p>
    <TrackingModal v-if="editor" v-bind="editor" @close="editor = undefined" />
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef, watch, onBeforeUnmount } from 'vue'
import { normalizeSubjectTrackBinding } from '@/core/custom-effects/config'
import { isEqual } from 'lodash'
import { IconComponents } from '@/constants/iconComponents'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { sourceTimes } from '@/core/tracking/reader'
import {
  timelineToSourceUs,
  clipTime,
  sourceSpan,
  frameAt,
  intersects,
  timecode as time,
  type TimeSpan,
} from '@/core/tracking/time'
import { generateIdWithPrefix } from '@/core/utils/idGenerator'
import { type TrackDraft, type TrackSource, type SubjectTrack } from '@/core/tracking/track'
import { assetPersistenceService } from '@/core/asset/persistence'
import type { TrackStats } from '@/core/tracking/binary'
import { readSubjectTrack, writeSubjectTrack } from '@/core/tracking/storage'
import type { TrackingEditor } from './useTrackingDraft'
import HoverButton from '@/components/base/HoverButton.vue'
import { useTrackingText } from './text'
const TrackingModal = defineAsyncComponent(() => import('./TrackingModal.vue'))
const props = defineProps<{ clip: UnifiedTimelineItemData }>()
const store = useUnifiedStore()
const t = useTrackingText()
const media = computed(() => store.getMediaItem(props.clip.mediaItemId))
const tracks = computed(() => media.value?.metadata?.subjectTracks ?? [])
const source = computed<TrackSource | undefined>(() => {
  const video = media.value?.runtime.bunny?.bunnyMedia
  if (!video?.width || !video.height) return
  return { width: video.width, height: video.height, rotation: video.clockwiseRotation }
})
const lifetime = new AbortController()
let closed = false
onBeforeUnmount(() => {
  lifetime.abort()
  closed = true
})
const session = assetPersistenceService.captureContext()
const context = {
  ...session,
  assertActive() {
    session.assertActive()
    if (closed) throw new Error('跟踪面板已关闭')
  },
}
const range = computed(() => clipTime(props.clip.timeRange))
const opening = ref(false)
const unavailable = ref(new Set<string>())
const summaries = ref(new Map<string, { stats: TrackStats; intervals: TimeSpan[] }>())
const candidates = computed(() => {
  const span = range.value
  return tracks.value
    .filter((track) => intersects(span, track))
    .map((track) => {
      const data = summaries.value.get(track.id)
      const summary = data?.stats
      const status = summary?.reviewCount
        ? 'review'
        : data?.intervals.some((run) => run.startUs <= span.startUs && run.endUs >= span.endUs)
          ? 'done'
          : 'partial'
      return {
        track,
        summary,
        status,
        unavailable: unavailable.value.has(track.id),
      }
    })
})
const rows = computed(() => candidates.value.filter((row) => row.unavailable || row.summary?.count))
const reading = computed(() => candidates.value.some((row) => !row.unavailable && !row.summary))
const visibleCount = computed(() => rows.value.filter((row) => row.summary?.count).length)
const retryList = ref(0)
watch(
  [range, tracks, media, retryList],
  async ([span, , asset], _, onCleanup) => {
    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    summaries.value.clear()
    unavailable.value.clear()
    if (!asset) return
    for (const { track, summary } of candidates.value) {
      if (summary) continue
      try {
        const { stats, intervals } = await readSubjectTrack(context, asset.id, track, span)
        if (cancelled) return
        summaries.value.set(track.id, { stats, intervals })
      } catch {
        if (cancelled) return
        unavailable.value.add(track.id)
      }
    }
  },
  { immediate: true },
)
const error = ref(false)
const deleting = shallowRef<{ track: SubjectTrack; button: EventTarget }>()
const intervals = shallowRef<TimeSpan[]>()
const followerCount = computed(() => {
  const trackId = deleting.value?.track.id
  if (!trackId) return 0
  const sourceIds = new Set(
    store.timelineItems
      .filter((clip) => clip.mediaType === 'video' && clip.mediaItemId === props.clip.mediaItemId)
      .map((clip) => clip.id),
  )
  const effectCount = store.customEffectItems.filter((item) =>
    (item.runtime.subjectTrackParamKeys ?? Object.keys(item.effectParams ?? {})).some((key) => {
      const source = normalizeSubjectTrackBinding(item.effectParams?.[key])
      return source?.subjectTrackId === trackId && sourceIds.has(source.clipId)
    }),
  ).length
  return (
    effectCount +
    store.timelineItems.filter((item) => {
      const source = item.motionFollow?.source
      return source?.subjectTrackId === trackId && sourceIds.has(source.clipId)
    }).length
  )
})
const affected = computed(() => {
  const runs = intervals.value
  if (!runs) return
  const ids = new Set<string>()
  for (const item of store.timelineItems) {
    if (item.mediaType !== 'video' || item.mediaItemId !== props.clip.mediaItemId) continue
    const span = clipTime(item.timeRange)
    if (runs.some((run) => intersects(run, span))) ids.add(item.id)
  }
  return ids.size
})
watch([range, tracks, media], () => {
  deleting.value = undefined
})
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
const editor = shallowRef<TrackingEditor>()

async function open(original?: SubjectTrack, restart = false) {
  if (opening.value || editor.value) return
  const clip = props.clip
  const runtime = clip.runtime.clipRuntime
  const asset = media.value
  const video = asset?.runtime.bunny?.bunnyMedia
  const file = video?.getOriFile()
  const input = source.value
  const span = range.value
  if (!asset || !video || !file || !runtime || !input) return
  const current = () => {
    context.assertActive()
    return (
      !closed &&
      asset === media.value &&
      context.projectId === store.projectId &&
      store.selectedClipTimelineItemId === clip.id &&
      store.getTimelineItem(clip.id)?.runtime.clipRuntime === runtime &&
      range.value === span &&
      (!original ||
        isEqual(
          tracks.value.find((row) => row.id === original.id),
          original,
        ))
    )
  }
  opening.value = true
  try {
    error.value = false
    await store.pause()
    if (!current()) return
    const times = await sourceTimes(video, lifetime.signal)
    if (!current()) return
    const bounds = sourceSpan(times, span)
    const at = timelineToSourceUs(clip, store.currentFrame) ?? span.startUs
    let number = tracks.value.length + 1
    while (tracks.value.some((row) => row.name === t('defaultName', { number }))) number++
    const draft: TrackDraft = {
      id: original?.id ?? generateIdWithPrefix('subject'),
      name: original?.name ?? t('defaultName', { number }),
      frames: {},
    }
    if (original && !restart) {
      try {
        const data = await readSubjectTrack(context, asset.id, original, times)
        if (!current()) return
        if (unavailable.value.delete(original.id)) {
          retryList.value++
          if (!data.intervals.some((run) => intersects(run, span))) return
        }
        draft.frames = data.frames
      } catch {
        if (current()) unavailable.value.add(original.id)
        return
      }
      if (!current()) return
    }
    editor.value = {
      source: input,
      restart,
      file,
      video,
      times,
      bounds,
      initial: Math.max(bounds.start, Math.min(bounds.end - 1, frameAt(times, at))),
      track: draft,
      async save(updated) {
        if (!current()) return false
        const saved =
          original && !restart && updated.frames === draft.frames
            ? { ...original, name: updated.name }
            : await writeSubjectTrack(context, asset.id, updated, times)
        if (!current()) return false
        try {
          await assetPersistenceService.commitSubjectTrack(asset, context, original, saved)
          return true
        } catch {
          return false
        }
      },
    }
  } catch {
    if (!closed) error.value = true
  } finally {
    opening.value = false
  }
}

async function deleteTrack(track: SubjectTrack, event: MouseEvent) {
  const asset = media.value
  if (!asset || !event.currentTarget || opening.value) return
  if (deleting.value?.track !== track) {
    const pending = { track, button: event.currentTarget }
    deleting.value = pending
    intervals.value = summaries.value.get(track.id)?.intervals
    if (!intervals.value) {
      try {
        const data = await readSubjectTrack(context, asset.id, track, range.value)
        if (deleting.value === pending) intervals.value = data.intervals
      } catch {
        // A broken payload still has a removable descriptor. Never guess a clip count.
        if (deleting.value === pending) unavailable.value.add(track.id)
      }
    }
    return
  }
  deleting.value = undefined
  opening.value = true
  error.value = false
  try {
    await assetPersistenceService.commitSubjectTrack(asset, context, track, undefined)
  } catch {
    error.value = true
  } finally {
    opening.value = false
  }
}
</script>
<style scoped>
.row {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
}
.grow {
  flex: 1;
  min-width: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
}
.entry {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--spacing-sm) var(--spacing-md);
  align-items: center;
  margin-bottom: var(--spacing-md);
  -webkit-font-smoothing: antialiased;
}
.entry > .warn {
  grid-column: 1 / -1;
  text-wrap: pretty;
}
.track-card,
.delete {
  min-height: 40px;
  border: none;
  padding: 0;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
}
.track-card {
  text-align: start;
  font-size: var(--font-size-base);
  color: var(--color-text-primary);
  border-radius: var(--border-radius-xlarge);
}
.surface {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--spacing-xs);
  padding: var(--spacing-md);
  border-radius: inherit;
  background: var(--color-bg-tertiary);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 6%);
}
.track-name {
  font-weight: 500;
}
.secondary,
.warn {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  font-variant-numeric: tabular-nums;
}
.warn {
  color: var(--color-warning);
}
.delete {
  min-width: 40px;
  font-size: var(--font-size-sm);
  color: color-mix(in srgb, var(--color-accent-error) 64%, white);
  border-radius: 999px;
}
.delete span {
  display: block;
  padding: var(--spacing-sm) var(--spacing-md);
  border-radius: inherit;
  background-color: color-mix(in srgb, var(--color-accent-error) 10%, transparent);
}
.surface,
.delete span {
  transition:
    transform 150ms ease-out,
    background-color 150ms ease-out,
    box-shadow 150ms ease-out;
}
.track-card:focus-visible,
.delete:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
.track-card:disabled,
.delete:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
@media (hover: hover) {
  .track-card:enabled:hover .surface {
    transform: var(--lift, translateY(-2px));
    background-color: var(--color-bg-hover);
    box-shadow:
      0 0 0 1px rgb(255 255 255 / 13%),
      0 4px 8px rgb(0 0 0 / 22%);
  }
  .delete:enabled:hover span {
    background-color: var(--color-error-alpha);
  }
}
.entry .delete[data-confirming] span {
  color: var(--color-text-primary);
  background-color: var(--color-accent-error-hover);
}
.track-card:enabled:active .surface,
.delete:enabled:active span {
  transform: var(--press, scale(0.96));
}
@media (prefers-reduced-motion: reduce) {
  .entry .surface,
  .entry .delete span {
    transition: none;
    --lift: none;
    --press: none;
  }
}
</style>

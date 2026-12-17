<template>
  <UniversalModal
    show
    :width="maximized ? '100vw' : '90vw'"
    :height="maximized ? '100vh' : '90vh'"
    max-width="100vw"
    max-height="100vh"
    :mask-closable="false"
    :esc-closable="false"
    :closable="!saving"
    @close="close"
  >
    <template #header>
      <div class="row header">
        <strong>{{ t('title') }}</strong>
        <input
          v-model="name"
          class="property-input"
          :aria-label="t('name')"
          :placeholder="t('name')"
          :disabled="saving"
        />
        <span v-if="!name.trim()" class="warn">{{ t('emptyName') }}</span>
        <span class="space" />
        <HoverButton
          :disabled="saving || !!busy || loading || !canUndo"
          :title="t('undo')"
          @click="undo(-1)"
          ><component :is="IconComponents.UNDO" size="16px"
        /></HoverButton>
        <HoverButton
          :disabled="saving || !!busy || loading || !canRedo"
          :title="t('redo')"
          @click="undo(1)"
          ><component :is="IconComponents.REDO" size="16px"
        /></HoverButton>
        <HoverButton variant="small" @click="maximized = !maximized">{{
          t(maximized ? 'restore' : 'maximize')
        }}</HoverButton>
      </div>
    </template>
    <div class="layout" :inert="saving">
      <div class="workspace">
        <TrackingCanvas
          :source="source"
          @ready="attachCanvas"
          :box="corrected && !busy ? original[index]?.box : displayedFrame?.box"
          :confirmed="
            !!displayedFrame?.confirmed || (shown !== undefined && summary.temporary.has(shown))
          "
          :path="busy === 'run' ? '' : path"
          :mode="editing && !busy && !playing && !loading && !failed ? tool : null"
          :candidate="busy ? undefined : candidate"
          :points="busy === 'run' ? [] : points"
          :mask="busy ? undefined : mask"
          @select="select"
          @prompt="segment"
        />
        <aside class="property-section">
          <template v-if="busy">
            <div class="row progress">
              <span>{{ progress }}</span>
              <span v-if="live" :class="status" :title="t('frame', { number: index + 1 })">
                {{ t(status) }}
              </span>
            </div>
            <HoverButton class="action" @click="stop">{{
              t(busy === 'run' ? 'stopKeep' : 'stop')
            }}</HoverButton>
          </template>
          <template v-else>
            <template v-if="editing && !failed">
              <div class="row">
                <HoverButton
                  v-for="key in ['point', 'box'] as const"
                  :key="key"
                  :class="tool === key ? 'chosen' : ''"
                  @click="tool = key"
                  >{{ t(key) }}</HoverButton
                >
                <span class="space" />
                <HoverButton variant="small" @click="clear">{{ t('clear') }}</HoverButton>
              </div>
              <p>{{ t(tool === 'point' ? 'pointHint' : 'boxHint') }}</p>
              <HoverButton
                v-if="!hasSteps('both') && hasResults && !corrected"
                class="action"
                :disabled="!canTrack"
                @click="confirmFrame"
              >
                {{ t('confirmFrame') }}
              </HoverButton>
              <div v-if="hasResults" class="row edit-actions">
                <HoverButton @click="inspect">{{ t('back') }}</HoverButton>
                <HoverButton v-if="corrected" class="correct" @click="finishSelection">
                  {{ t('finishCorrection') }}
                </HoverButton>
              </div>
            </template>
            <template v-if="!failed && !correcting && showTrackingControls">
              <h4>{{ t('model') }}</h4>
              <SearchableSelect
                v-model="tier"
                :searchable="false"
                :options="options(Object.keys(trackingTiers))"
              />
              <div class="directions">
                <HoverButton
                  v-for="direction in directions"
                  :key="direction"
                  :class="direction === 'both' ? 'both action' : 'direction'"
                  :disabled="!canTrack || !hasSteps(direction)"
                  @click="run(direction)"
                >
                  <span>
                    <span v-if="direction === 'backward'" aria-hidden="true">← </span
                    >{{ t(direction)
                    }}<span v-if="direction === 'forward'" aria-hidden="true"> →</span>
                  </span>
                  <small v-if="hasSteps(direction)" aria-hidden="true">{{
                    rangeLabel(direction)
                  }}</small>
                </HoverButton>
              </div>
              <p>{{ t('boundaryHint') }}</p>
            </template>
            <h4>{{ title }}</h4>
            <p v-if="restart" class="warn">{{ t('restartWarning') }}</p>
            <div class="row">
              <span>{{ t('frame', { number: index + 1 }) }}</span
              ><span class="space" /><span :class="status">{{ t(status) }}</span>
            </div>
            <HoverButton v-if="inspecting" class="correct" :disabled="loading" @click="correct">
              {{ t(current ? 'correct' : 'choose') }}
            </HoverButton>
            <div class="navigation">
              <template v-if="inspecting">
                <HoverButton
                  variant="small"
                  :disabled="prev === undefined"
                  @click="prev !== undefined && seek(prev)"
                  >{{ t('prevAnchor') }}</HoverButton
                >
                <HoverButton
                  variant="small"
                  :disabled="next === undefined"
                  @click="next !== undefined && seek(next)"
                  >{{ t('nextAnchor') }}</HoverButton
                >
              </template>
              <HoverButton
                v-for="direction in ['previous', 'next'] as const"
                :key="direction"
                variant="small"
                :disabled="!summary.checks.length"
                @click="jumpToCheck(direction)"
              >
                {{ t(direction === 'previous' ? 'prevCheck' : 'nextCheck') }}
              </HoverButton>
            </div>
            <template v-if="failed">
              <p class="warn">{{ t('decodeError', { number: index + 1 }) }}</p>
              <HoverButton @click="seek(index)">{{ t('retry') }}</HoverButton>
            </template>
            <template v-else>
              <p v-if="error" class="warn">{{ error }}</p>
              <HoverButton v-if="retry" @click="retry()">{{ t('retry') }}</HoverButton>
            </template>
            <div v-if="extent.before || extent.after" class="scope">
              <div class="row" v-if="extent.before">
                <span>{{ t('earlierFrames', { count: extent.before }) }}</span>
                <HoverButton variant="small" :aria-pressed="before" @click="toggleSide('before')">
                  {{ t(before ? 'excludeBefore' : 'includeBefore') }}
                </HoverButton>
              </div>
              <div class="row" v-if="extent.after">
                <span>{{ t('laterFrames', { count: extent.after }) }}</span>
                <HoverButton variant="small" :aria-pressed="after" @click="toggleSide('after')">
                  {{ t(after ? 'excludeAfter' : 'includeAfter') }}
                </HoverButton>
              </div>
            </div>
          </template>
        </aside>
      </div>
      <TrackingTimeline
        :bounds="bounds"
        :clip="clip"
        :times="times"
        :index="index"
        :playing="playing"
        :locked="!!busy"
        :summary="summary"
        :processed="live?.span"
        @seek="seek"
        @play="play"
      />
    </div>
    <template #footer>
      <div class="row">
        <span>{{
          t('count', { done: live?.count ?? summary.count, total: clip.end - clip.start })
        }}</span>
        <span class="space" />
        <HoverButton variant="large" :disabled="saving" @click="close">{{
          t('cancel')
        }}</HoverButton>
        <HoverButton
          variant="large"
          class="action"
          :disabled="!name.trim() || !summary.count || !!busy || saving || (editing && !corrected)"
          @click="saveTrack"
          >{{ t('save') }}</HoverButton
        >
      </div>
    </template>
  </UniversalModal>
  <UniversalModal
    v-if="discard"
    show
    :z-index="1010"
    :title="t('discardTitle')"
    :cancel-text="t('stay')"
    :confirm-text="t('discard')"
    @close="discard = false"
    @confirm="emit('close')"
  >
    {{ t('discardHint') }}
  </UniversalModal>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import UniversalModal from '@/components/modals/UniversalModal.vue'
import HoverButton from '@/components/base/HoverButton.vue'
import SearchableSelect from '@/components/base/SearchableSelect.vue'
import { IconComponents } from '@/constants/iconComponents'
import { checkTarget, frameStatus, motionPath, type TrackingDirection } from '@/core/tracking/track'
import { trackingTiers } from '@/core/tracking/tiers'
import { useTrackingDraft, type TrackingEditor } from './useTrackingDraft'
import { useTrackingText } from './text'
import TrackingTimeline from './TrackingTimeline.vue'
import TrackingCanvas from './TrackingCanvas.vue'

const props = defineProps<TrackingEditor>()
const emit = defineEmits<{ close: [] }>()
const t = useTrackingText()
const {
  index,
  shown,
  attachCanvas,
  playing,
  loading,
  failed,
  pause,
  clip,
  bounds,
  extent,
  before,
  after,
  toggleSide,
  name,
  frames,
  original,
  corrected,
  correcting,
  confirmFrame,
  finishSelection,
  editing,
  tool,
  tier,
  candidate,
  mask,
  points,
  busy,
  progress,
  error,
  retry,
  live,
  summary,
  ranges,
  hasResults,
  dirty,
  clear,
  seek,
  play,
  inspect,
  correct,
  undo,
  select,
  segment,
  run,
  stop,
  snapshot,
  canUndo,
  canRedo,
} = useTrackingDraft(props)
const inspecting = computed(() => !editing.value && !failed.value)
const title = computed(() => {
  if (!editing.value) return t('inspect')
  return t(hasResults.value ? 'correct' : 'choose')
})
const maximized = ref(false)
const discard = ref(false)
const saving = ref(false)
const current = computed(() => live.value?.frame ?? frames.value[index.value])
const displayedFrame = computed(
  () => live.value?.frame ?? (shown.value === undefined ? undefined : frames.value[shown.value]),
)
const status = computed(() =>
  summary.value.temporary.has(index.value) ? 'confirmed' : frameStatus(current.value),
)
const path = computed(() => motionPath(frames.value, clip.value))
const prev = computed(() => {
  const { start } = ranges.value.both
  return start > clip.value.start ? start - 1 : undefined
})
const next = computed(() => {
  const { end } = ranges.value.both
  return end < clip.value.end ? end : undefined
})
const directions = ['backward', 'forward', 'both'] as const
const canTrack = computed(
  () => !loading.value && !playing.value && !!(editing.value ? candidate.value : current.value),
)
const showTrackingControls = computed(() => hasSteps('both') && (editing.value || !!current.value))
function jumpToCheck(direction: 'previous' | 'next') {
  const target = checkTarget(summary.value, index.value, direction)
  if (target !== undefined) seek(target)
}
function hasSteps(direction: TrackingDirection) {
  const { start, end } = ranges.value[direction]
  return end - start > 1
}
function rangeLabel(direction: TrackingDirection) {
  const { start, end } = ranges.value[direction]
  return t('frameRange', { first: start + 1, last: end })
}
const options = (keys: string[]) => keys.map((value) => ({ value, label: t(value) }))

function close() {
  if (saving.value) return
  if (playing.value) pause()
  if (dirty.value) discard.value = true
  else emit('close')
}
async function saveTrack() {
  saving.value = true
  try {
    if (await props.save(snapshot())) emit('close')
    else error.value = t('saveError')
  } catch {
    error.value = t('writeError')
  } finally {
    saving.value = false
  }
}
function key(event: KeyboardEvent) {
  event.stopPropagation()
  if (event.key === 'Escape') {
    if (discard.value) discard.value = false
    else close()
    return
  }
  if (discard.value || saving.value || busy.value || event.target instanceof HTMLInputElement)
    return
  if (event.key === ' ') {
    event.preventDefault()
    play()
  }
  if (event.key === 'ArrowLeft') seek(index.value - 1)
  if (event.key === 'ArrowRight') seek(index.value + 1)
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    undo(event.shiftKey ? 1 : -1)
  }
}
onMounted(() => window.addEventListener('keydown', key, true))
onBeforeUnmount(() => window.removeEventListener('keydown', key, true))
</script>

<style scoped>
.row {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
  font-size: var(--font-size-base);
  color: var(--color-text-secondary);
}
.scope {
  display: grid;
  gap: var(--spacing-sm);
  padding-top: var(--spacing-md);
  border-top: 1px solid var(--color-border-primary);
}
.scope .row {
  justify-content: space-between;
  font-size: var(--font-size-sm);
}
.navigation button {
  white-space: normal;
  min-height: 24px;
  height: auto;
  line-height: 1.3;
}
.scope button {
  background: var(--color-bg-tertiary);
}
.scope button[aria-pressed='true'] {
  color: var(--color-accent-primary);
}
.header {
  flex: 1;
  margin-right: var(--spacing-md);
}
.header strong {
  font-size: var(--font-size-lg);
  color: var(--color-text-primary);
}
.header input {
  max-width: 300px;
}
.space {
  flex: 1;
}
.layout {
  --tracking-confirmed: #ff901f;
  height: 100%;
  min-height: 330px;
  display: flex;
  flex-direction: column;
}
.workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(224px, 22vw, 300px);
  flex: 1;
  min-height: 0;
  gap: var(--spacing-lg);
}
aside {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-md);
  overflow: auto;
  margin: 0;
  padding-right: var(--spacing-sm);
  font-size: var(--font-size-base);
  color: var(--color-text-secondary);
}
aside h4,
aside p {
  margin: 0;
}
aside p {
  font-size: var(--font-size-sm);
  line-height: 1.5;
}
aside > * {
  flex-shrink: 0;
}
aside .action {
  white-space: normal;
}
.edit-actions {
  justify-content: center;
  flex-wrap: wrap;
}
.navigation,
.directions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--spacing-sm);
}
.direction,
.correct {
  background: var(--color-bg-tertiary);
  padding: var(--spacing-sm);
}
.direction {
  flex-direction: column;
  gap: var(--spacing-xs);
  white-space: normal;
}
.both {
  grid-column: 1 / -1;
  flex-wrap: wrap;
}
.directions small {
  font-size: var(--font-size-xs);
  font-variant-numeric: tabular-nums;
}
.action,
.chosen {
  padding: var(--spacing-sm) var(--spacing-md);
}
.action:not(:disabled),
.chosen {
  background: var(--color-accent-primary);
  color: var(--color-text-primary);
}
.action:hover:not(:disabled),
.chosen:hover:not(:disabled) {
  background: var(--color-accent-primary-hover);
}
.warn,
.review {
  color: var(--color-warning);
}
.done {
  color: var(--color-success);
}
.confirmed {
  color: var(--tracking-confirmed);
}
.progress {
  justify-content: space-between;
  flex-wrap: wrap;
  font-variant-numeric: tabular-nums;
  color: var(--color-info);
}
input {
  accent-color: var(--color-accent-primary);
}
</style>

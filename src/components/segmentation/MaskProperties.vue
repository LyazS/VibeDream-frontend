<template>
  <section class="property-section masks">
    <h4 class="row">
      <span class="grow">{{ t('masks') }} · {{ rows.length }}</span>
      <NDropdown
        v-model:show="menuOpen"
        trigger="click"
        placement="bottom-end"
        size="small"
        :disabled="!canAdd"
        :options="createOptions"
        :menu-props="() => ({ role: 'menu', 'aria-label': t('add') })"
        :node-props="() => ({ role: 'menuitem' })"
        @select="create"
      >
        <HoverButton
          variant="small"
          :disabled="!canAdd"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          @keydown.tab="menuOpen = false"
        >
          <component :is="IconComponents.ADD" size="14px" aria-hidden="true" />
          {{ t('add') }}
          <component :is="IconComponents.DROPDOWN" size="14px" aria-hidden="true" />
        </HoverButton>
      </NDropdown>
    </h4>
    <p v-if="!rows.length" class="secondary">{{ t('empty') }}</p>
    <div v-for="row in rows" :key="row.mask.id" class="entry">
      <button
        type="button"
        class="track-card card"
        :aria-label="ui('edit') + ' ' + row.mask.name"
        :aria-describedby="'mask-info-' + row.mask.id"
        :disabled="removing || !clip.runtime.clipRuntime"
        @click="edit(row.mask.type, row.mask)"
      >
        <span class="surface">
          <span class="row">
            <span :id="'mask-name-' + row.mask.id" class="grow track-name" :title="row.mask.name">{{
              row.mask.name
            }}</span>
            <span class="secondary" :class="{ warn: row.status === 'unavailable' }">{{
              t(row.status)
            }}</span>
          </span>
          <span :id="'mask-info-' + row.mask.id" class="secondary">{{
            video ? time(row.start) + ' – ' + time(row.end) : t(row.mask.type)
          }}</span>
        </span>
      </button>
      <button
        type="button"
        class="delete"
        :data-confirming="deleting?.mask === row.mask || undefined"
        :disabled="removing"
        :aria-describedby="'mask-name-' + row.mask.id"
        @click="remove(row.mask, $event)"
        @keydown.tab="deleting = undefined"
      >
        <span>{{ deleting?.mask === row.mask ? ui('confirmDelete') : t('delete') }}</span>
      </button>
      <div v-if="deleting?.mask === row.mask" class="warn" role="status">
        {{ t('confirmDelete', { name: row.mask.name, count: references(row.mask.id) }) }}
      </div>
    </div>
    <div class="options">
      <label class="toggle">
        <input
          type="checkbox"
          :disabled="!binding || (!binding.enabled && !selected)"
          :checked="binding?.enabled"
          @change="update({ enabled: !binding?.enabled })"
        />
        <span class="check"
          ><component :is="IconComponents.CHECK" size="13" aria-hidden="true"
        /></span>
        {{ t('enable') }}
      </label>
      <div class="row choice">
        <span>{{ t('mask') }}</span>
        <SearchableSelect
          :model-value="binding?.maskId ?? ''"
          :searchable="false"
          :options="options"
          :placeholder="selected?.name ?? t('unavailable')"
          :max-height="160"
          @change="choose"
        />
      </div>
      <p v-if="binding && !selected" class="warn">{{ t('invalid') }}</p>
      <p v-else-if="clip.runtime.maskError" class="warn">{{ clip.runtime.maskError }}</p>
      <p v-for="gap in gaps" :key="gap" class="warn">{{ t('missing') }} · {{ gap }}</p>
      <template v-if="selected">
        <label class="toggle">
          <input
            type="checkbox"
            :checked="binding?.invert"
            @change="update({ invert: !binding?.invert })"
          />
          <span class="check"
            ><component :is="IconComponents.CHECK" size="13" aria-hidden="true"
          /></span>
          {{ t('invert') }}
        </label>
        <div v-for="key in ['featherPx', 'expandPx'] as const" :key="key" class="adjust">
          <span>{{ t(key === 'featherPx' ? 'feather' : 'expand') }}</span>
          <input
            type="range"
            :aria-label="t(key === 'featherPx' ? 'feather' : 'expand')"
            :min="key === 'featherPx' ? 0 : -64"
            max="64"
            :value="adjustment[key] ?? binding?.[key] ?? 0"
            @input="adjustment[key] = ($event.target as HTMLInputElement).valueAsNumber"
            @change="adjust(key, ($event.target as HTMLInputElement).valueAsNumber)"
            @pointercancel="delete adjustment[key]"
          />
          <NumberInput
            :model-value="adjustment[key] ?? binding?.[key] ?? 0"
            :precision="0"
            :min="key === 'featherPx' ? 0 : -64"
            :max="64"
            :show-controls="false"
            unit="px"
            @change="adjust(key, $event)"
          />
        </div>
      </template>
    </div>
    <component
      :is="editors[editor.kind]"
      v-if="editor && asset"
      :asset="asset"
      :clip="clip"
      :initial="editor.initial"
      :original="editor.mask"
      :references="references(editor.mask?.id)"
      @close="editor = undefined"
    />
  </section>
</template>
<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef, watch } from 'vue'
import { NDropdown } from 'naive-ui'
import { IconComponents } from '@/constants/iconComponents'
import { useTrackingText } from '@/components/tracking/text'
import { useDeleteConfirmation } from '@/components/tracking/useDeleteConfirmation'
import SearchableSelect from '@/components/base/SearchableSelect.vue'
import NumberInput from '@/components/base/NumberInput.vue'
import HoverButton from '@/components/base/HoverButton.vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { assetPersistenceService } from '@/core/asset/persistence'
import type { SubjectMask } from '@/core/segmentation/mask'
import { sourceFrameAt, type SubjectMaskBinding } from '@/core/segmentation/binding'
import { openSubjectMask } from '@/core/segmentation/storage'
import { framesToTimecodeCompact as time } from '@/core/utils/timeUtils'
import { useMaskText } from './text'
const editors = {
  portrait: defineAsyncComponent(() => import('./PortraitMaskEditor.vue')),
  object: defineAsyncComponent(() => import('./ObjectMaskEditor.vue')),
}
const props = defineProps<{ clip: UnifiedTimelineItemData }>()
const store = useUnifiedStore()
const t = useMaskText()
const ui = useTrackingText()
const asset = computed(() => store.getMediaItem(props.clip.mediaItemId))
const video = computed(() => props.clip.mediaType === 'video')
const binding = computed(() => props.clip.subjectMask)
const masks = computed(() => asset.value?.metadata?.subjectMasks ?? [])
const selected = computed(() => masks.value.find((m) => m.id === binding.value?.maskId))
const start = computed(() => (video.value ? props.clip.timeRange.clipStartTime : 0))
const end = computed(() => (video.value ? props.clip.timeRange.clipEndTime : 1))
const visible = computed(() =>
  masks.value.filter((m) => m.startFrame < end.value && m.endFrame > start.value),
)
const checks = ref<Record<string, boolean>>({})
watch(
  visible,
  async (list, _, cleanup) => {
    const controller = new AbortController()
    cleanup(() => controller.abort())
    checks.value = {}
    const context = assetPersistenceService.captureContext()
    for (const m of list) {
      if (controller.signal.aborted) return
      try {
        const reader = await openSubjectMask(context, props.clip.mediaItemId, m, controller.signal)
        await reader.dispose()
        if (!controller.signal.aborted) checks.value[m.id] = true
      } catch {
        if (!controller.signal.aborted) checks.value[m.id] = false
      }
    }
  },
  { immediate: true },
)
const rows = computed(() =>
  visible.value.map((mask) => ({
    mask,
    start: Math.max(start.value, mask.startFrame),
    end: Math.min(end.value, mask.endFrame),
    status:
      checks.value[mask.id] === undefined
        ? 'checking'
        : !checks.value[mask.id]
          ? 'unavailable'
          : mask.startFrame <= start.value && mask.endFrame >= end.value
            ? 'done'
            : 'partial',
  })),
)
const gaps = computed(() => {
  const mask = selected.value
  if (!mask || !video.value) return []
  return [
    [start.value, Math.min(end.value, mask.startFrame)],
    [Math.max(start.value, mask.endFrame), end.value],
  ]
    .filter(([a, b]) => b > a)
    .map(([a, b]) => time(a) + ' – ' + time(b))
})
const options = computed(() => [
  { value: '', label: t('select') },
  ...rows.value.map(({ mask }) => ({ value: mask.id, label: mask.name })),
])
const menuOpen = ref(false)
const removing = ref(false)
const editor = shallowRef<{ kind: SubjectMask['type']; mask?: SubjectMask; initial: number }>()
const canAdd = computed(
  () => !!asset.value && !!props.clip.runtime.clipRuntime && !removing.value && !editor.value,
)
const createOptions = computed(() => [
  { key: 'portrait', label: t('portrait') },
  { key: 'object', label: t('object') },
])
function create(key: string | number) {
  if (key === 'portrait' || key === 'object') void edit(key)
}
async function edit(kind: SubjectMask['type'], mask?: SubjectMask) {
  const clip = props.clip
  await store.pause()
  if (props.clip !== clip || !canAdd.value) return
  const range = props.clip.timeRange
  const at = store.currentFrame
  const initial =
    video.value && at >= range.timelineStartTime && at < range.timelineEndTime
      ? sourceFrameAt(range, at)
      : start.value
  editor.value = { kind, mask, initial }
}
function references(id?: string) {
  return id
    ? store.timelineItems.filter(
        (c) => c.mediaItemId === props.clip.mediaItemId && c.subjectMask?.maskId === id,
      ).length
    : 0
}
const deleting = shallowRef<{ mask: SubjectMask; button: EventTarget }>()
watch(visible, () => (deleting.value = undefined))
useDeleteConfirmation(deleting)
async function remove(mask: SubjectMask, event: MouseEvent) {
  if (removing.value || !asset.value || !event.currentTarget) return
  if (deleting.value?.mask !== mask) {
    deleting.value = { mask, button: event.currentTarget }
    return
  }
  deleting.value = undefined
  removing.value = true
  try {
    await assetPersistenceService.commitSubjectMask(
      asset.value,
      assetPersistenceService.captureContext(),
      mask,
      undefined,
    )
  } catch (e) {
    store.messageError(String(e))
  } finally {
    removing.value = false
  }
}
function choose(maskId: string) {
  return store.setSubjectMaskWithHistory(
    props.clip.id,
    maskId ? { ...binding.value, maskId, enabled: binding.value?.enabled ?? false } : undefined,
  )
}
function update(change: Partial<SubjectMaskBinding>) {
  if (binding.value)
    return store.setSubjectMaskWithHistory(props.clip.id, { ...binding.value, ...change })
}
type Edge = 'featherPx' | 'expandPx'
const adjustment = ref<Partial<Record<Edge, number>>>({})
watch(binding, () => (adjustment.value = {}))
function adjust(key: Edge, value: number) {
  delete adjustment.value[key]
  update({ [key]: value })
}
</script>
<style scoped src="../tracking/analysisList.css"></style>
<style scoped src="../tracking/analysisToggle.css"></style>
<style scoped>
.options {
  border-top: 1px solid var(--color-bg-quaternary);
  color: var(--color-text-secondary);
  font-size: var(--font-size-base);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--spacing-sm);
  padding-top: var(--spacing-sm);
  margin-top: var(--spacing-md);
}
.choice .searchable-select {
  flex: 1;
  min-width: 0;
}
.toggle:has(input:disabled) {
  opacity: 0.55;
}
.toggle input:disabled {
  cursor: not-allowed;
}
.adjust {
  display: grid;
  grid-template-columns: minmax(60px, auto) minmax(36px, 1fr) 64px;
  align-items: center;
  min-height: 28px;
  gap: var(--spacing-sm);
  color: var(--color-text-tertiary);
}
.adjust input[type='range'] {
  min-width: 0;
  width: 100%;
  margin: 0;
  cursor: pointer;
  accent-color: var(--color-primary);
}
.adjust .number-input-container {
  min-width: 0;
}
p {
  margin: 0;
  line-height: 1.5;
}
</style>

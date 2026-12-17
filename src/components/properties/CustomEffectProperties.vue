<template>
  <div class="custom-effect-properties">
    <div class="custom-effect-header">
      <div class="custom-effect-title">
        <component :is="IconComponents.MAGIC" size="16px" />
        <span class="custom-effect-name" :title="effectName">{{ effectName }}</span>
      </div>
      <div class="custom-effect-header-actions">
        <n-button size="tiny" secondary @click="openEffectDirectory">
          <template #icon>
            <component :is="IconComponents.FOLDER_OPEN" size="14px" />
          </template>
          {{ t('properties.customEffect.openDirectory') }}
        </n-button>
      </div>
    </div>

    <div class="properties-section">
      <h3 class="section-title">{{ t('properties.customEffect.basicInfo') }}</h3>
      <div class="info-row">
        <span class="info-label">{{ t('properties.mediaItem.name') }}</span>
        <span class="info-value">{{ effectName }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('properties.mediaItem.type') }}</span>
        <span class="info-value">{{ t('properties.customEffect.typeValue') }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('properties.customEffect.package') }}</span>
        <span class="info-value">{{ effectName }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('properties.customEffect.track') }}</span>
        <span class="info-value">{{ trackName }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('properties.customEffect.timeRange') }}</span>
        <span class="info-value">{{ timeRangeLabel }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('properties.customEffect.duration') }}</span>
        <span class="info-value">{{ durationLabel }}</span>
      </div>
    </div>

    <div class="properties-section">
      <h3 class="section-title">{{ t('properties.mediaItem.statusInfo') }}</h3>
      <div class="status-display">
        <component :is="statusIcon" size="18px" :class="statusIconClass" />
        <span class="status-text" :class="statusIconClass">{{ statusLabel }}</span>
      </div>
      <div v-if="item.timelineStatus === 'error' && item.runtime.error" class="error-message">
        <span class="error-label">{{ t('properties.customEffect.errorDetails') }}:</span>
        <span class="error-text">{{ item.runtime.error }}</span>
      </div>
    </div>

    <div class="properties-section">
      <h3 class="section-title">{{ t('properties.customEffect.params') }}</h3>
      <div v-if="parameterRows.length > 0" class="parameter-list">
        <template v-for="row in parameterRows" :key="item.id + ':' + row.key">
          <div v-if="row.definition.type === 'subjectTrack'" class="subject-track">
            <span :title="row.definition.description">{{ row.definition.label || row.key }}</span>
            <SubjectTrackField
              :effect="item"
              :param-key="row.key"
              :source="typeof row.value === 'object' ? row.value : undefined"
              @change="setTrack(row.key, $event)"
            />
          </div>
          <CustomEffectParamField
            v-else
            :item-id="item.id"
            :param-key="row.key"
            :definition="row.definition"
            :model-value="row.value"
            @preview="handleParamPreview(row, $event)"
            @commit="handleParamCommit(row, $event)"
          />
        </template>
      </div>
      <p v-else-if="definitionsLoading" class="params-empty">
        {{ t('properties.customEffect.paramsLoading') }}
      </p>
      <p v-else class="params-empty">{{ t('properties.customEffect.paramsEmpty') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton } from 'naive-ui'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'
import { framesToTimecodeCompact } from '@/core/utils/timeUtils'
import { IconComponents } from '@/constants/iconComponents'
import CustomEffectParamField from '@/components/properties/CustomEffectParamField.vue'
import SubjectTrackField from '@/components/tracking/SubjectTrackField.vue'
import { coerceCustomEffectParamValue } from '@/core/custom-effects/config'
import type {
  SubjectTrackBinding,
  CustomEffectParamDefinition,
  CustomEffectParamValue,
  CustomEffectTimelineItemData,
} from '@/core/custom-effects/types'

interface Props {
  item: CustomEffectTimelineItemData
}

const props = defineProps<Props>()
const unifiedStore = useUnifiedStore()
const { t } = useAppI18n()

const effectName = computed(
  () =>
    unifiedStore.getDirectory(props.item.effectDirectoryId)?.name ?? props.item.effectDirectoryId,
)

const trackName = computed(
  () => unifiedStore.getTrack(props.item.trackId)?.name ?? props.item.trackId,
)

const durationFrames = computed(
  () => props.item.timeRange.timelineEndTime - props.item.timeRange.timelineStartTime,
)

const timeRangeLabel = computed(
  () =>
    `${framesToTimecodeCompact(props.item.timeRange.timelineStartTime)} - ${framesToTimecodeCompact(props.item.timeRange.timelineEndTime)}`,
)

const durationLabel = computed(
  () =>
    `${t('properties.customEffect.durationFrames', { count: durationFrames.value })} / ${framesToTimecodeCompact(durationFrames.value)}`,
)

const statusIcon = computed(() => {
  if (props.item.timelineStatus === 'error') return IconComponents.WARNING
  if (props.item.timelineStatus === 'loading') return IconComponents.LOADING
  return IconComponents.CHECK
})

const statusIconClass = computed(() => {
  if (props.item.timelineStatus === 'error') return 'status-icon-error'
  if (props.item.timelineStatus === 'loading') return 'status-icon-processing'
  return 'status-icon-ready'
})

const statusLabel = computed(() => t(`properties.customEffect.status.${props.item.timelineStatus}`))

interface CustomEffectParamRow {
  key: string
  definition: CustomEffectParamDefinition
  value: CustomEffectParamValue | undefined
}

const loadedDefinitions = ref<Record<string, CustomEffectParamDefinition>>({})
const definitionsLoading = ref(false)
const editBefore = ref<Record<string, unknown> | null>(null)

const runtimeDefinitions = computed(
  () => props.item.runtime.effectInstance?.effectPackage.config.params,
)
const definitions = computed(() => runtimeDefinitions.value ?? loadedDefinitions.value)
const parameterRows = computed<CustomEffectParamRow[]>(() =>
  Object.entries(definitions.value).map(([key, definition]) => ({
    key,
    definition,
    value:
      coerceCustomEffectParamValue(definition, props.item.effectParams?.[key]) ??
      (definition.type === 'subjectTrack' ? undefined : (definition.default ?? '')),
  })),
)

watch(
  () => props.item.id,
  () => {
    editBefore.value = null
  },
  { immediate: true },
)
watch(
  () => props.item.effectDirectoryId,
  () => {
    void loadDefinitions()
  },
  { immediate: true },
)
watch(
  () => props.item.timelineStatus,
  () => {
    void loadDefinitions()
  },
)

async function loadDefinitions(): Promise<void> {
  const directoryId = props.item.effectDirectoryId
  definitionsLoading.value = true
  try {
    const next = await unifiedStore.getCustomEffectParamDefinitions(directoryId)
    if (props.item.effectDirectoryId === directoryId) {
      loadedDefinitions.value = next
    }
  } catch (error) {
    console.error('[custom-effect] 读取参数定义失败', error)
  } finally {
    if (props.item.effectDirectoryId === directoryId) {
      definitionsLoading.value = false
    }
  }
}

async function setTrack(key: string, binding?: SubjectTrackBinding) {
  const next = { ...props.item.effectParams }
  if (binding) next[key] = binding
  else delete next[key]
  await unifiedStore.setCustomEffectParams(props.item.id, next)
}

function handleParamPreview(row: CustomEffectParamRow, value: CustomEffectParamValue): void {
  const coerced = coerceCustomEffectParamValue(row.definition, value)
  if (coerced === undefined) return
  if (!editBefore.value) {
    editBefore.value = { ...(props.item.effectParams ?? {}) }
  }
  unifiedStore.previewCustomEffectParams(props.item.id, {
    ...(props.item.effectParams ?? {}),
    [row.key]: coerced,
  })
}

function handleParamCommit(row: CustomEffectParamRow, value: CustomEffectParamValue): void {
  const coerced = coerceCustomEffectParamValue(row.definition, value)
  if (coerced === undefined) return
  const before = editBefore.value ?? { ...(props.item.effectParams ?? {}) }
  editBefore.value = null
  void unifiedStore
    .setCustomEffectParams(
      props.item.id,
      {
        ...(props.item.effectParams ?? {}),
        [row.key]: coerced,
      },
      before,
    )
    .catch((error) => {
      console.error('[custom-effect] 修改参数失败', error)
    })
}

function openEffectDirectory(): void {
  if (!unifiedStore.getDirectory(props.item.effectDirectoryId)) return
  unifiedStore.setLibrarySection('media')
  unifiedStore.navigateToDir(props.item.effectDirectoryId)
  unifiedStore.selectLibraryAsset(props.item.effectDirectoryId)
}
</script>

<style scoped>
.subject-track {
  display: grid;
  gap: var(--spacing-md);
  min-width: 0;
  font-size: var(--font-size-base);
  color: var(--color-text-secondary);
}
.custom-effect-properties {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
  padding: var(--spacing-md) var(--spacing-lg) var(--spacing-lg);
  min-width: 0;
}

.custom-effect-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-md);
  padding-bottom: var(--spacing-md);
  border-bottom: 1px solid var(--color-border-primary);
}

.custom-effect-header-actions {
  display: flex;
  align-items: center;
  gap: var(--spacing-xs);
  flex: none;
}

.custom-effect-title {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: var(--spacing-xs);
  min-width: 0;
  color: var(--color-text-primary);
}

.custom-effect-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
}

.properties-section {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-xs);
  min-width: 0;
}

.section-title {
  margin: 0;
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
}

.info-row {
  display: flex;
  justify-content: space-between;
  gap: var(--spacing-md);
  padding: 2px 0;
}

.info-label {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  flex-shrink: 0;
}

.info-value {
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  text-align: right;
  overflow-wrap: anywhere;
}

.status-display {
  display: flex;
  align-items: center;
  gap: var(--spacing-xs);
}

.status-text {
  font-size: var(--font-size-sm);
}

.status-icon-ready {
  color: var(--color-status-success);
}

.status-icon-processing {
  color: var(--color-status-processing);
}

.status-icon-error {
  color: var(--color-status-error);
}

.error-message {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--spacing-xs) var(--spacing-sm);
  border-radius: var(--border-radius-small);
  background: rgba(239, 68, 68, 0.08);
}

.error-label {
  color: var(--color-status-error);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
}

.error-text {
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  overflow-wrap: anywhere;
}

.parameter-list {
  display: flex;
  flex-direction: column;
}

.params-empty {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  line-height: 1.5;
}
</style>

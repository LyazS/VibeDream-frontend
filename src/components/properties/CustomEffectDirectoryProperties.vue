<template>
  <div class="custom-effect-directory-properties">
    <div class="custom-effect-directory-header">
      <div class="custom-effect-directory-title">
        <component :is="IconComponents.MAGIC" size="16px" />
        <span class="custom-effect-directory-name" :title="directory.name">
          {{ directory.name }}
        </span>
      </div>
    </div>

    <div class="properties-section">
      <h3 class="section-title">{{ t('properties.customEffect.basicInfo') }}</h3>
      <div class="info-row">
        <span class="info-label">{{ t('properties.mediaItem.name') }}</span>
        <span class="info-value">{{ directory.name }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('properties.mediaItem.type') }}</span>
        <span class="info-value">{{ t('properties.customEffect.typeValue') }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('properties.customEffect.referencedClips') }}</span>
        <span class="info-value">{{ packageItemCount }}</span>
      </div>
    </div>

    <div class="properties-section">
      <h3 class="section-title">{{ t('properties.mediaItem.statusInfo') }}</h3>
      <n-button
        size="small"
        secondary
        :loading="compileLoading"
        :disabled="compileDisabled"
        @click="recompile"
      >
        <template #icon>
          <component :is="IconComponents.REFRESH" size="14px" />
        </template>
        {{
          compileLoading
            ? t('properties.customEffect.recompiling')
            : t('properties.customEffect.recompilePackage')
        }}
      </n-button>
      <p class="compile-hint">{{ t('properties.customEffect.recompileHint') }}</p>
      <p v-if="packageItemCount > 1" class="compile-hint">
        {{ t('properties.customEffect.recompileSharedHint', { count: packageItemCount }) }}
      </p>
      <p v-if="packageItemCount === 0" class="compile-hint">
        {{ t('properties.customEffect.recompileEmpty') }}
      </p>
      <p v-else-if="rendererUnavailable" class="compile-hint">
        {{ t('properties.customEffect.recompileRendererUnavailable') }}
      </p>
      <div v-if="failureMessages.length > 0" class="error-message">
        <span class="error-label">{{ t('properties.customEffect.recompileFailure') }}</span>
        <span v-for="message in failureMessages" :key="message" class="error-text">
          {{ message }}
        </span>
      </div>
      <p v-else-if="successMessage" class="success-message">{{ successMessage }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton } from 'naive-ui'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'
import { IconComponents } from '@/constants/iconComponents'
import type { VirtualDirectory } from '@/core/directory/types'

interface Props {
  directory: VirtualDirectory
}

const props = defineProps<Props>()
const unifiedStore = useUnifiedStore()
const { t } = useAppI18n()

const compiling = ref(false)
const lastCompiledCount = ref<number | null>(null)
const failures = ref<Array<{ itemId: string; message: string }>>([])
const thrownError = ref<string | null>(null)

const packageItems = computed(() =>
  unifiedStore.customEffectItems.filter((item) => item.effectDirectoryId === props.directory.id),
)
const packageItemCount = computed(() => packageItems.value.length)
const rendererUnavailable = computed(
  () => !unifiedStore.isMediaBunnyReady || !!unifiedStore.mediaBunnyError,
)
const compileLoading = computed(() => compiling.value)
const compileDisabled = computed(
  () => compileLoading.value || packageItemCount.value === 0 || rendererUnavailable.value,
)
const failureMessages = computed(() => {
  if (thrownError.value) return [thrownError.value]
  return [...new Set(failures.value.map((failure) => failure.message))]
})
const successMessage = computed(() =>
  lastCompiledCount.value === null
    ? ''
    : t('properties.customEffect.recompileSuccess', { count: lastCompiledCount.value }),
)

watch(
  () => props.directory.id,
  () => {
    lastCompiledCount.value = null
    failures.value = []
    thrownError.value = null
  },
  { immediate: true },
)

async function recompile(): Promise<void> {
  if (compileDisabled.value) return
  compiling.value = true
  lastCompiledCount.value = null
  failures.value = []
  thrownError.value = null
  try {
    const result = await unifiedStore.recompileCustomEffectPackage(props.directory.id)
    lastCompiledCount.value = result.compiledItemIds.length
    failures.value = result.failures
  } catch (error) {
    thrownError.value = error instanceof Error ? error.message : String(error)
  } finally {
    compiling.value = false
  }
}
</script>

<style scoped>
.custom-effect-directory-properties {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
  padding: var(--spacing-md) var(--spacing-lg) var(--spacing-lg);
  min-width: 0;
}

.custom-effect-directory-header {
  display: flex;
  align-items: center;
  gap: var(--spacing-md);
  padding-bottom: var(--spacing-md);
  border-bottom: 1px solid var(--color-border-primary);
}

.custom-effect-directory-title {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: var(--spacing-xs);
  min-width: 0;
  color: var(--color-text-primary);
}

.custom-effect-directory-name {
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

.compile-hint {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  line-height: 1.5;
}

.success-message {
  margin: 0;
  color: var(--color-status-success);
  font-size: var(--font-size-xs);
  line-height: 1.5;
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
</style>

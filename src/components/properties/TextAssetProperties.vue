<template>
  <div class="text-asset-properties">
    <div class="text-asset-header">
      <span class="text-asset-name" :title="asset.name">{{ asset.name }}</span>
      <n-button size="tiny" secondary @click="openEditor">
        <template #icon>
          <component :is="IconComponents.EXPAND" size="14px" />
        </template>
        {{ t('media.textFile.expandEdit') }}
      </n-button>
    </div>

    <div class="properties-section">
      <div class="info-row">
        <span class="info-label">{{ t('properties.mediaItem.type') }}</span>
        <span class="info-value">{{ typeLabel }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('media.textFile.encoding') }}</span>
        <span class="info-value">UTF-8</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('media.textFile.size') }}</span>
        <span class="info-value">{{ sizeLabel }}</span>
      </div>
    </div>

    <div class="properties-section">
      <h3 class="section-title">{{ t('media.textFile.contentPreview') }}</h3>
      <TextCodePreview :asset="asset" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { NButton } from 'naive-ui'
import { useAppI18n } from '@/core/composables/useI18n'
import { useUnifiedStore } from '@/core/unifiedStore'
import { IconComponents } from '@/constants/iconComponents'
import {
  formatTextByteSize,
  getTextByteLength,
  getTextFileTypeLabelKey,
} from '@/core/text-assets/textFileDefinitions'
import type { TextLibraryAssetData } from '@/core/text-assets/types'
import TextCodePreview from './TextCodePreview.vue'

interface Props {
  asset: TextLibraryAssetData
}

const props = defineProps<Props>()
const { t } = useAppI18n()
const unifiedStore = useUnifiedStore()

const typeLabel = computed(() => t(getTextFileTypeLabelKey(props.asset.ext)))
const sizeLabel = computed(() => {
  const content = props.asset.runtime.content
  return content === null ? '—' : formatTextByteSize(getTextByteLength(content))
})

function openEditor(): void {
  unifiedStore.openTextEditor(props.asset.id)
}
</script>

<style scoped>
.text-asset-properties {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
  padding: var(--spacing-md) var(--spacing-lg) var(--spacing-lg);
  min-width: 0;
}

.text-asset-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-md);
  padding-bottom: var(--spacing-md);
  border-bottom: 1px solid var(--color-border-primary);
}

.text-asset-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
}

.properties-section {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-xs);
  min-width: 0;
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

.section-title {
  margin: 0;
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
}
</style>

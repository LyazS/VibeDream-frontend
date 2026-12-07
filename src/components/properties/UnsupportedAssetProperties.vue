<template>
  <div class="unsupported-asset-properties">
    <div v-if="'invalid' in asset" class="unsupported-banner unsupported-banner--error">
      {{ t('media.invalidAssetHint') }}
      <div class="recovery-error">{{ asset.errorMessage }}</div>
    </div>
    <div v-else class="unsupported-banner">
      {{ t('media.unsupportedAssetHint') }}
    </div>
    <div class="info-row">
      <span class="info-label">{{ t('properties.mediaItem.name') }}</span>
      <span class="info-value">{{ asset.name }}</span>
    </div>
    <div class="info-row">
      <span class="info-label">Family</span>
      <span class="info-value">{{ asset.family }}</span>
    </div>
    <div class="info-row">
      <span class="info-label">Format</span>
      <span class="info-value">{{ asset.format }}</span>
    </div>
    <div class="info-row">
      <span class="info-label">{{ t('media.textFile.size') }}</span>
      <span class="info-value">{{ formatTextByteSize(asset.content.byteLength) }}</span>
    </div>
    <div v-if="'invalid' in asset" class="info-row">
      <span class="info-label">{{ t('media.recoveryErrorCode') }}</span>
      <span class="info-value">{{ asset.errorCode }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useAppI18n } from '@/core/composables/useI18n'
import { formatTextByteSize } from '@/core/text-assets/textFileDefinitions'
import type { InvalidLibraryAsset, UnsupportedLibraryAsset } from '@/core/asset/types'

type Props = {
  asset: UnsupportedLibraryAsset | InvalidLibraryAsset
}

defineProps<Props>()
const { t } = useAppI18n()
</script>

<style scoped>
.unsupported-asset-properties {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-md);
  padding: var(--spacing-md) var(--spacing-lg) var(--spacing-lg);
}

.unsupported-banner {
  padding: var(--spacing-sm) var(--spacing-md);
  border: 1px solid var(--color-border-primary);
  border-radius: var(--border-radius-small);
  background-color: var(--color-bg-quaternary);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.unsupported-banner--error {
  color: var(--color-text-danger);
}

.recovery-error {
  margin-top: var(--spacing-xs);
  color: var(--color-text-secondary);
}

.info-row {
  display: flex;
  justify-content: space-between;
  gap: var(--spacing-md);
  font-size: var(--font-size-sm);
}

.info-label {
  color: var(--color-text-secondary);
}

.info-value {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-primary);
}
</style>

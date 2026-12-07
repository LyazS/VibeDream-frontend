<template>
  <div class="binary-asset-properties">
    <div class="properties-section">
      <div class="info-row">
        <span class="info-label">{{ t('properties.mediaItem.name') }}</span>
        <span class="info-value">{{ asset.name }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('properties.mediaItem.type') }}</span>
        <span class="info-value">{{ formatLabel }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">Family</span>
        <span class="info-value">{{ asset.family }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('media.textFile.size') }}</span>
        <span class="info-value">{{ fileSizeLabel }}</span>
      </div>
    </div>

    <div v-if="lut" class="properties-section">
      <h3 class="section-title">{{ t('media.lutInfo.title') }}</h3>
      <div v-if="lut.title" class="info-row">
        <span class="info-label">{{ t('media.lutInfo.titleLabel') }}</span>
        <span class="info-value">{{ lut.title }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('media.lutInfo.dimension') }}</span>
        <span class="info-value">{{ lutTypeLabel }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('media.lutInfo.size') }}</span>
        <span class="info-value">{{ lutSizeLabel }}</span>
      </div>
      <div class="info-row">
        <span class="info-label">{{ t('media.lutInfo.domain') }}</span>
        <span class="info-value">{{ domainLabel }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useAppI18n } from '@/core/composables/useI18n'
import { formatTextByteSize } from '@/core/text-assets/textFileDefinitions'
import { parseLutMetadata } from '@/core/lut-assets/types'
import type { BinaryLibraryAssetData } from '@/core/binary-assets/types'

interface Props {
  asset: BinaryLibraryAssetData
}

const props = defineProps<Props>()
const { t } = useAppI18n()

const lut = computed(() => parseLutMetadata(props.asset.metadata))
const fileSizeLabel = computed(() => formatTextByteSize(props.asset.content.byteLength))
const formatLabel = computed(() =>
  props.asset.format === 'binary.cube' ? t('media.lut') : props.asset.format,
)
const lutTypeLabel = computed(() => {
  if (!lut.value) return '—'
  return lut.value.lutType === '3d' ? '3D' : '1D'
})
const lutSizeLabel = computed(() => {
  if (!lut.value) return '—'
  return lut.value.lutType === '3d'
    ? `${lut.value.size} × ${lut.value.size} × ${lut.value.size}`
    : String(lut.value.size)
})
const domainLabel = computed(() => {
  if (!lut.value) return '—'
  return `${lut.value.domainMin.join(', ')} → ${lut.value.domainMax.join(', ')}`
})
</script>

<style scoped>
.binary-asset-properties {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
  padding: var(--spacing-md) var(--spacing-lg) var(--spacing-lg);
}

.properties-section {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-xs);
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

.section-title {
  margin: 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-primary);
}
</style>

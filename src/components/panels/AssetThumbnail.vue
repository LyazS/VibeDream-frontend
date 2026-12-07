<template>
  <TextAssetThumbnail v-if="textAsset" :asset-id="assetId" :compact="compact" />
  <MediaItemThumbnail v-else-if="mediaAsset" :media-id="assetId" :compact="compact" />
  <div v-else class="generic-asset-thumbnail" :class="{ 'is-compact': compact }">
    <div class="generic-asset-icon">
      <component
        :is="binaryAsset ? IconComponents.IMAGE_LARGE : IconComponents.TEXT_FILE"
        :size="compact ? '20px' : '40px'"
      />
    </div>
    <span v-if="extensionLabel" class="generic-asset-badge">{{ extensionLabel }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import { IconComponents } from '@/constants/iconComponents'
import { isBinaryAsset, isMediaAsset, isTextAsset, isUnsupportedAsset } from '@/core/asset/types'
import MediaItemThumbnail from '@/components/panels/MediaItemThumbnail.vue'
import TextAssetThumbnail from '@/components/panels/TextAssetThumbnail.vue'

interface Props {
  assetId: string
  compact?: boolean
}

const props = withDefaults(defineProps<Props>(), { compact: false })
const unifiedStore = useUnifiedStore()
const asset = computed(() => unifiedStore.getAsset(props.assetId))
const textAsset = computed(() => (isTextAsset(asset.value) ? asset.value : null))
const mediaAsset = computed(() => (isMediaAsset(asset.value) ? asset.value : null))
const binaryAsset = computed(() => (isBinaryAsset(asset.value) ? asset.value : null))
const extensionLabel = computed(() => {
  const current = asset.value
  if (!current) return ''
  const label = current.content.extension.replace(/^\./, '').toUpperCase()
  return isUnsupportedAsset(current) ? `${label} · ?` : label
})
</script>

<style scoped>
.generic-asset-thumbnail {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--border-radius-small);
  background-color: rgba(255, 255, 255, 0.04);
  color: var(--color-text-secondary);
}

.generic-asset-icon {
  display: flex;
  align-items: center;
  justify-content: center;
}

.generic-asset-badge {
  position: absolute;
  top: 3px;
  right: 3px;
  padding: 1px 4px;
  border-radius: 3px;
  background-color: rgba(120, 125, 135, 0.82);
  color: #fff;
  font-family: 'Courier New', monospace;
  font-size: 9px;
  line-height: 1.3;
}

.generic-asset-thumbnail.is-compact .generic-asset-badge {
  top: 2px;
  right: 2px;
  font-size: 8px;
  padding: 0 3px;
}
</style>

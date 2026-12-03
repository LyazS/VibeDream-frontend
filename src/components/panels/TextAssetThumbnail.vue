<template>
  <div v-if="asset" class="text-asset-thumbnail" :class="{ 'is-compact': compact }">
    <div class="text-asset-icon" :class="`ext-${extensionClass}`">
      <component :is="icon" :size="compact ? '20px' : '44px'" />
    </div>
    <span class="text-asset-badge" :class="`ext-${extensionClass}`">{{ asset.ext }}</span>
  </div>
  <div v-else class="text-asset-thumbnail is-missing">
    <component :is="IconComponents.QUESTION" :size="compact ? '16px' : '20px'" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import { IconComponents } from '@/constants/iconComponents'

interface Props {
  assetId: string
  compact?: boolean
}

const props = withDefaults(defineProps<Props>(), { compact: false })
const unifiedStore = useUnifiedStore()

const asset = computed(() => unifiedStore.getTextAsset(props.assetId))
const extensionClass = computed(() => (asset.value?.ext ?? '.txt').slice(1))
const icon = computed(() => {
  switch (asset.value?.ext) {
    case '.json':
      return IconComponents.JSON_FILE
    case '.md':
      return IconComponents.MARKDOWN_FILE
    default:
      return IconComponents.TEXT_FILE
  }
})
</script>

<style scoped>
.text-asset-thumbnail {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--border-radius-small);
  background-color: rgba(0, 0, 0, 0.12);
  color: var(--color-text-secondary);
}

.text-asset-thumbnail.is-missing {
  color: var(--color-text-hint);
}

.text-asset-icon {
  display: flex;
  align-items: center;
  justify-content: center;
}

.text-asset-icon.ext-json {
  color: #f0b35b;
}

.text-asset-icon.ext-md {
  color: #b7a6f7;
}

.text-asset-icon.ext-txt {
  color: var(--color-text-secondary);
}

.text-asset-badge {
  position: absolute;
  top: 3px;
  right: 3px;
  padding: 1px 4px;
  border-radius: 3px;
  font-family: 'Courier New', monospace;
  font-size: 9px;
  line-height: 1.3;
  letter-spacing: 0.02em;
  color: #fff;
}

.text-asset-badge.ext-json {
  background-color: rgba(217, 139, 42, 0.82);
}

.text-asset-badge.ext-md {
  background-color: rgba(137, 112, 214, 0.85);
}

.text-asset-badge.ext-txt {
  background-color: rgba(120, 125, 135, 0.82);
}

.text-asset-thumbnail.is-compact .text-asset-badge {
  top: 2px;
  right: 2px;
  font-size: 8px;
  padding: 0 3px;
}
</style>

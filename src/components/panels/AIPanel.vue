<template>
  <div class="panel">
    <n-tabs
      v-model:value="unifiedStore.aiPanelActiveTab"
      type="line"
      animated
      style="padding: 0 var(--spacing-md)"
    >
      <template #prefix>
        <component :is="IconComponents.SPARKLING" size="16px" style="padding: 0" />
      </template>
      <n-tab
        v-if="showItemPropertyTest"
        name="item-property-test"
        :tab="t('aiPanel.devtools.property.title')"
      >
      </n-tab>
      <n-tab
        v-if="showMediaSearchTest"
        name="media-search-test"
        :tab="t('aiPanel.devtools.mediaSearch.title')"
      >
      </n-tab>
      <template #suffix>
        <div class="header-buttons">
          <HoverButton @click="$emit('close')" :title="t('common.close')">
            <template #icon>
              <component :is="IconComponents.CLOSE" size="18px" />
            </template>
          </HoverButton>
        </div>
      </template>
    </n-tabs>
    <div
      v-if="showMediaSearchTest"
      v-show="unifiedStore.aiPanelActiveTab === 'media-search-test'"
      style="flex: 1; display: flex; flex-direction: column; overflow: hidden"
    >
      <MediaSearchTestPanel />
    </div>
    <div
      v-if="showItemPropertyTest"
      v-show="unifiedStore.aiPanelActiveTab === 'item-property-test'"
      style="flex: 1; display: flex; flex-direction: column; overflow: hidden; min-height: 0"
    >
      <ItemPropertyTestPanel />
    </div>
  </div>
</template>

<script setup lang="ts">
import { NTab, NTabs } from 'naive-ui'
import { IconComponents } from '@/constants/iconComponents'
import HoverButton from '@/components/base/HoverButton.vue'
import MediaSearchTestPanel from '../devtools/MediaSearchTestPanel.vue'
import ItemPropertyTestPanel from '../devtools/ItemPropertyTestPanel.vue'
import { useAppI18n } from '@/core/composables/useI18n'
import { useUnifiedStore } from '@/core/unifiedStore'
import {
  SHOW_MEDIA_SEARCH_TEST,
  SHOW_ITEM_PROPERTY_TEST,
} from '@/config/runtimeConfig'
import { enabledApiCapabilities } from '@/config/apiCapabilities'

const { t } = useAppI18n()
const unifiedStore = useUnifiedStore()
const showMediaSearchTest =
  SHOW_MEDIA_SEARCH_TEST &&
  enabledApiCapabilities.has('ai-tasks') &&
  enabledApiCapabilities.has('media.indexing') &&
  enabledApiCapabilities.has('media.retrieval') &&
  enabledApiCapabilities.has('media.rerank') &&
  enabledApiCapabilities.has('media.validate')
const showItemPropertyTest =
  SHOW_ITEM_PROPERTY_TEST && enabledApiCapabilities.has('item-properties')

// 定义事件
defineEmits<{
  close: []
}>()
</script>

<style scoped>
/* 确保面板占满整个高度 */
.panel {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
}
.header-buttons {
  display: flex;
  gap: var(--spacing-sm);
  align-items: center;
}
</style>

<template>
  <div class="properties-panel">
    <!-- 媒体多选状态 -->
    <n-scrollbar v-if="mediaMultiSelectInfo" class="properties-scroll-area">
      <div class="media-multi-select-state">
        <component :is="IconComponents.CHECKBOX_MULTIPLE" size="32px" />
        <p>{{ t('properties.multiSelect.title', { count: mediaMultiSelectInfo.count }) }}</p>
        <p class="hint">{{ t('properties.multiSelect.hint') }}</p>

        <!-- 选中项目列表 -->
        <div class="selected-items-list">
          <div v-for="item in mediaMultiSelectInfo.items" :key="item?.id" class="selected-item">
            <span class="item-name">
              {{ item?.name || t('properties.multiSelect.unknownMedia') }}
            </span>
            <span class="item-type">{{
              item ? getLibraryAssetTypeLabel(item) : t('properties.mediaTypes.unknown')
            }}</span>
          </div>
        </div>
      </div>
    </n-scrollbar>

    <!-- 自定义效果包目录单选状态 -->
    <n-scrollbar v-else-if="selectedCustomEffectDirectory" class="properties-scroll-area">
      <div class="media-properties-content">
        <CustomEffectDirectoryProperties :directory="selectedCustomEffectDirectory" />
      </div>
    </n-scrollbar>

    <!-- 文本资产单选状态 -->
    <n-scrollbar v-else-if="selectedTextAsset" class="properties-scroll-area">
      <div class="media-properties-content">
        <TextAssetProperties :asset="selectedTextAsset" />
      </div>
    </n-scrollbar>

    <n-scrollbar v-else-if="selectedFontAsset" class="properties-scroll-area">
      <div class="media-properties-content">
        <FontAssetProperties :asset="selectedFontAsset" />
      </div>
    </n-scrollbar>
    <n-scrollbar v-else-if="selectedBinaryAsset" class="properties-scroll-area">
      <div class="media-properties-content">
        <BinaryAssetProperties :asset="selectedBinaryAsset" />
      </div>
    </n-scrollbar>
    <n-scrollbar v-else-if="selectedUnsupportedAsset" class="properties-scroll-area">
      <div class="media-properties-content">
        <UnsupportedAssetProperties :asset="selectedUnsupportedAsset" />
      </div>
    </n-scrollbar>
    <n-scrollbar v-else-if="selectedInvalidAsset" class="properties-scroll-area">
      <div class="media-properties-content">
        <UnsupportedAssetProperties :asset="selectedInvalidAsset" />
      </div>
    </n-scrollbar>
    <n-scrollbar v-else-if="selectedMediaItem" class="properties-scroll-area">
      <div class="media-properties-content">
        <MediaItemProperties :media-item="selectedMediaItem" />
      </div>
    </n-scrollbar>

    <!-- 时间轴多选状态 -->
    <n-scrollbar v-else-if="multiSelectInfo" class="properties-scroll-area">
      <div class="multi-select-state">
        <component :is="IconComponents.CHECKBOX_MULTIPLE" size="32px" />
        <p>{{ t('properties.multiSelect.title', { count: multiSelectInfo.count }) }}</p>
        <p class="hint">{{ t('properties.multiSelect.hint') }}</p>

        <!-- 选中项目列表 -->
        <div class="selected-items-list">
          <div v-for="item in multiSelectInfo.items" :key="item.id" class="selected-item">
            <span class="item-name">{{ item.label }}</span>
            <span class="item-type">{{ item.typeLabel }}</span>
          </div>
        </div>
      </div>
    </n-scrollbar>

    <!-- 自定义效果单选状态 -->
    <n-scrollbar v-else-if="selectedCustomEffectItem" class="properties-scroll-area">
      <div class="media-properties-content">
        <CustomEffectProperties :item="selectedCustomEffectItem" />
      </div>
    </n-scrollbar>

    <!-- 时间轴单选状态 -->
    <template v-else-if="selectedTimelineItem">
      <!-- 只在 ready 状态时显示完整属性面板 -->
      <template v-if="selectedTimelineItem.timelineStatus === 'ready'">
        <n-tabs v-model:value="activePropertyTab" type="line" animated class="property-tabs">
          <n-tab
            v-for="tab in propertyTabs"
            :key="tab.key"
            :name="tab.key"
            :tab="t(tab.labelKey)"
          />
        </n-tabs>

        <n-scrollbar class="properties-scroll-area">
          <div class="properties-content properties-content--tabbed">
            <!-- 基础属性 -->
            <UnifiedClipProperties
              v-if="activePropertyTab === 'basic'"
              :selected-timeline-item="selectedTimelineItem"
              :current-frame="currentFrame"
            />

            <TrackingProperties
              v-else-if="activePropertyTab === 'tracking'"
              :key="selectedTimelineItem.id"
              :clip="selectedTimelineItem"
            />

            <!-- 预留标签占位 -->
            <div v-else class="tab-placeholder-state">
              <component :is="IconComponents.CHECKBOX_BLANK" size="32px" />
              <p>{{ t('properties.tabs.placeholderTitle', { tab: t(activeTabLabelKey) }) }}</p>
              <p class="hint">
                {{ t('properties.tabs.placeholderDescription', { tab: t(activeTabLabelKey) }) }}
              </p>
            </div>
          </div>
        </n-scrollbar>
      </template>

      <!-- 非ready状态时显示加载状态或简化属性 -->
      <n-scrollbar v-else class="properties-scroll-area">
        <div class="loading-properties">
          <div class="loading-icon">
            <component :is="IconComponents.LOADING" size="20px" />
          </div>
          <p class="loading-text">{{ t('properties.singleSelect.loading') }}</p>
          <p class="loading-status">
            {{
              t('properties.singleSelect.loadingStatus', {
                status: getStatusText(selectedTimelineItem),
              })
            }}
          </p>
        </div>
      </n-scrollbar>
    </template>

    <!-- 无选择状态 -->
    <n-scrollbar v-else class="properties-scroll-area">
      <div class="empty-state">
        <component :is="IconComponents.CHECKBOX_BLANK" size="32px" />
        <p>{{ t('properties.singleSelect.emptyHint') }}</p>
        <p class="hint">{{ t('properties.singleSelect.emptyHintDetail') }}</p>
      </div>
    </n-scrollbar>
  </div>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'
import { getTextFileTypeLabelKey } from '@/core/text-assets/textFileDefinitions'
import { NScrollbar, NTab, NTabs } from 'naive-ui'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { getStatusText } from '@/core/timelineitem/queries'
import { IconComponents } from '@/constants/iconComponents'
import type { PropertyTabKey } from '@/core/modules/UnifiedUIModule'

import TrackingProperties from '@/components/tracking/TrackingProperties.vue'
import UnifiedClipProperties from '@/components/properties/unified/UnifiedClipProperties.vue'
import MediaItemProperties from '@/components/properties/MediaItemProperties.vue'
import TextAssetProperties from '@/components/properties/TextAssetProperties.vue'
import FontAssetProperties from '@/components/properties/FontAssetProperties.vue'
import BinaryAssetProperties from '@/components/properties/BinaryAssetProperties.vue'
import UnsupportedAssetProperties from '@/components/properties/UnsupportedAssetProperties.vue'
import CustomEffectProperties from '@/components/properties/CustomEffectProperties.vue'
import CustomEffectDirectoryProperties from '@/components/properties/CustomEffectDirectoryProperties.vue'
import { CUSTOM_EFFECT_DIRECTORY_TYPE } from '@/core/custom-effects/types'
import { parseTimelineSelectionId } from '@/core/types/timelineSelection'
import type { UnifiedLibraryAssetData } from '@/core/asset/types'
import {
  isBinaryAsset,
  isFontAsset,
  isInvalidAsset,
  isMediaAsset,
  isTextAsset,
  isUnsupportedAsset,
} from '@/core/asset/types'

const unifiedStore = useUnifiedStore()
const { t } = useAppI18n()

const basePropertyTabs = [
  { key: 'basic', labelKey: 'properties.tabs.basic' },
  { key: 'animation', labelKey: 'properties.tabs.animation' },
] as const

const propertyTabs = computed(() => {
  const item = selectedTimelineItem.value
  return item?.mediaType === 'video' &&
    item.timelineStatus === 'ready' &&
    !unifiedStore.selectedLibraryAssetId &&
    !unifiedStore.isLibraryAssetMultiSelectMode
    ? [...basePropertyTabs, { key: 'tracking', labelKey: 'properties.tracking.tab' }] as const
    : basePropertyTabs
})

const activePropertyTab = computed<PropertyTabKey>({
  get: () => unifiedStore.activePropertyTab,
  set: (tab) => unifiedStore.setActivePropertyTab(tab),
})

// 选中的时间轴项目
const selectedTimelineItem = computed(() => {
  if (unifiedStore.isTimelineSelectionMultiSelectMode) return null
  if (!unifiedStore.selectedClipTimelineItemId) return null
  return unifiedStore.getTimelineItem(unifiedStore.selectedClipTimelineItemId) || null
})

// 选中的自定义效果时间轴项
const selectedCustomEffectItem = computed(() => {
  if (unifiedStore.isTimelineSelectionMultiSelectMode) return null
  if (!unifiedStore.selectedClipTimelineItemId) return null
  return unifiedStore.getCustomEffectItem(unifiedStore.selectedClipTimelineItemId) ?? null
})

// 选中的素材库资产（媒体或文本）
const selectedLibraryAsset = computed<UnifiedLibraryAssetData | null>(() => {
  if (unifiedStore.isLibraryAssetMultiSelectMode) return null

  const selectedId = unifiedStore.selectedLibraryAssetId
  if (!selectedId) return null

  return unifiedStore.getAsset(selectedId) ?? null
})

// 选中的素材库自定义效果包目录
const selectedCustomEffectDirectory = computed(() => {
  if (unifiedStore.isLibraryAssetMultiSelectMode) return null

  const selectedId = unifiedStore.selectedLibraryAssetId
  if (!selectedId) return null

  const directory = unifiedStore.getDirectory(selectedId)
  return directory?.type === CUSTOM_EFFECT_DIRECTORY_TYPE ? directory : null
})

const selectedMediaItem = computed(() => {
  const asset = selectedLibraryAsset.value
  return isMediaAsset(asset) ? asset : null
})

const selectedTextAsset = computed(() => {
  const asset = selectedLibraryAsset.value
  return isTextAsset(asset) ? asset : null
})

const selectedFontAsset = computed(() => {
  const asset = selectedLibraryAsset.value
  return isFontAsset(asset) ? asset : null
})

const selectedBinaryAsset = computed(() => {
  const asset = selectedLibraryAsset.value
  return isBinaryAsset(asset) ? asset : null
})

const selectedUnsupportedAsset = computed(() => {
  const asset = selectedLibraryAsset.value
  return isUnsupportedAsset(asset) ? asset : null
})
const selectedInvalidAsset = computed(() => {
  const asset = selectedLibraryAsset.value
  return isInvalidAsset(asset) ? asset : null
})

// 当前播放帧数
const currentFrame = computed(() => unifiedStore.currentFrame)

const activeTabLabelKey = computed(() => {
  return (
    propertyTabs.value.find((tab) => tab.key === activePropertyTab.value)?.labelKey ??
    'properties.tabs.basic'
  )
})

// 多选状态信息
const multiSelectInfo = computed(() => {
  if (!unifiedStore.isTimelineSelectionMultiSelectMode) return null

  const selectedIds = unifiedStore.selectedTimelineSelectionIds
  return {
    count: selectedIds.size,
    items: Array.from(selectedIds).map((selectionId) => {
      const parsed = parseTimelineSelectionId(selectionId)
      if (!parsed) {
        return {
          id: selectionId,
          label: t('properties.multiSelect.unknownMedia'),
          typeLabel: t('properties.mediaTypes.unknown'),
        }
      }

      const effectItem = unifiedStore.getCustomEffectItem(parsed.sourceId)
      if (effectItem) {
        return {
          id: selectionId,
          label:
            unifiedStore.getDirectory(effectItem.effectDirectoryId)?.name ??
            effectItem.effectDirectoryId,
          typeLabel: t('media.customEffect'),
        }
      }

      const item = unifiedStore.getTimelineItem(parsed.sourceId)
      return {
        id: selectionId,
        label: item ? getItemDisplayName(item) : t('properties.multiSelect.unknownMedia'),
        typeLabel: t('properties.mediaTypes.' + (item?.mediaType || 'unknown')),
      }
    }),
  }
})

// 媒体多选状态信息
const mediaMultiSelectInfo = computed(() => {
  if (!unifiedStore.isLibraryAssetMultiSelectMode) return null

  const selectedIds = unifiedStore.selectedLibraryAssetIds
  return {
    count: selectedIds.size,
    items: Array.from(selectedIds)
      .map((id) => unifiedStore.getAsset(id))
      .filter(Boolean),
  }
})

// 获取项目显示名称
const getItemDisplayName = (item: UnifiedTimelineItemData) => {
  if (!item) return '未知素材'

  return unifiedStore.getMediaItem(item.mediaItemId)?.name || '未知素材'
}

function getLibraryAssetTypeLabel(asset: UnifiedLibraryAssetData): string {
  if (isTextAsset(asset)) return t(getTextFileTypeLabelKey(asset.ext))
  if (isFontAsset(asset)) return t('media.font')
  if (isBinaryAsset(asset)) {
    return asset.format === 'binary.cube' ? t('media.lut') : t('media.binaryAsset')
  }
  if (isUnsupportedAsset(asset) || isInvalidAsset(asset)) return t('media.unsupportedAsset')
  return t('properties.mediaTypes.' + (asset.mediaType || 'unknown'))
}

watch(
  propertyTabs,
  (tabs) => {
    if (!tabs.some((tab) => tab.key === activePropertyTab.value)) {
      unifiedStore.setActivePropertyTab('basic')
    }
  },
  { immediate: true },
)
</script>

<style scoped>
.properties-panel {
  width: 100%;
  height: 100%;
  background-color: var(--color-bg-secondary);
  border-radius: var(--border-radius-medium);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.properties-scroll-area {
  flex: 1;
  min-height: 0;
}

/* 属性面板特定样式 - 通用属性样式已迁移到 styles/components/panels.css 和 styles/components/inputs.css */

.property-tabs {
  padding: 0 var(--spacing-lg);
  flex-shrink: 0;
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.06);
}

.property-tabs:deep(.n-tabs-nav) {
  padding: 0;
}

.property-tabs:deep(.n-tabs-tab) {
  min-height: 34px;
  padding: 0 var(--spacing-sm);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  transition-property: color, opacity;
  transition-duration: var(--transition-fast);
  transition-timing-function: ease-out;
}

.property-tabs:deep(.n-tabs-tab-wrapper:not(:last-child)) {
  margin-right: var(--spacing-xs);
}

.property-tabs:deep(.n-tabs-bar) {
  height: 2px;
}

.properties-content {
  padding: var(--spacing-md) var(--spacing-lg);
}

.properties-content--tabbed {
  min-height: 100%;
}

/* 媒体属性内容 */
.media-properties-content {
  padding: 0;
}

.properties-section + .properties-section {
  margin-top: var(--spacing-lg);
}

.section-title {
  margin: 0 0 var(--spacing-sm);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}

.info-row {
  display: flex;
  justify-content: space-between;
  gap: var(--spacing-md);
  padding: var(--spacing-xs) 0;
}

.info-label {
  color: var(--color-text-secondary);
  flex-shrink: 0;
}

.info-value {
  color: var(--color-text-primary);
  text-align: right;
  word-break: break-word;
}

/* 多选状态样式 */
.multi-select-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--color-text-secondary);
  padding: var(--spacing-lg);
  min-height: 100%;
  box-sizing: border-box;
}

.multi-select-state svg {
  color: var(--color-success);
  margin-bottom: var(--spacing-md);
}

.multi-select-state p {
  margin: var(--spacing-xs) 0;
  font-size: var(--font-size-base);
}

.multi-select-state > p:first-of-type {
  font-variant-numeric: tabular-nums;
  text-wrap: balance;
}

.multi-select-state .hint {
  font-size: var(--font-size-sm);
  color: var(--color-text-hint);
}

.selected-items-list {
  margin-top: var(--spacing-lg);
  width: 100%;
  max-width: 360px;
}

.selected-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  min-height: 32px;
  padding: var(--spacing-xs) var(--spacing-sm);
  margin-bottom: var(--spacing-xs);
  background: rgba(255, 255, 255, 0.055);
  border-radius: var(--border-radius-medium);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.055);
  font-size: var(--font-size-sm);
}

.selected-item .item-name {
  flex: 1;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-right: var(--spacing-sm);
}

.selected-item .item-type {
  color: var(--color-text-hint);
  font-size: var(--font-size-xs);
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

/* 加载状态样式 */
.loading-properties {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 100%;
  box-sizing: border-box;
  padding: var(--spacing-lg);
  text-align: center;
  color: var(--color-text-secondary);
}

.loading-icon {
  margin-bottom: var(--spacing-md);
  animation: spin 1s linear infinite;
}

.loading-icon svg {
  color: var(--color-accent-secondary);
}

.loading-text {
  font-size: var(--font-size-base);
  margin-bottom: var(--spacing-sm);
}

.loading-status {
  font-size: var(--font-size-sm);
  color: var(--color-text-hint);
}

.empty-state,
.media-multi-select-state,
.tab-placeholder-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--color-text-secondary);
  padding: var(--spacing-lg);
  min-height: 100%;
  box-sizing: border-box;
}

.empty-state svg,
.media-multi-select-state svg,
.tab-placeholder-state svg {
  margin-bottom: var(--spacing-md);
}

.empty-state p,
.media-multi-select-state p,
.tab-placeholder-state p {
  margin: var(--spacing-xs) 0;
  font-size: var(--font-size-base);
  text-wrap: balance;
}

.empty-state .hint,
.media-multi-select-state .hint,
.tab-placeholder-state .hint {
  font-size: var(--font-size-sm);
  color: var(--color-text-hint);
  text-wrap: pretty;
}

.media-multi-select-state > p:first-of-type {
  font-variant-numeric: tabular-nums;
}

@media (prefers-reduced-motion: reduce) {
  .property-tabs:deep(.n-tabs-tab) {
    transition-duration: 0ms;
  }

  .loading-icon {
    animation: none;
  }
}

@keyframes spin {
  0% {
    transform: rotate(0deg);
  }
  100% {
    transform: rotate(360deg);
  }
}
</style>

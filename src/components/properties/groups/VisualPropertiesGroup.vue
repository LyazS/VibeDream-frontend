<template>
  <div class="visual-properties-group">
    <div class="property-section">
      <h4>{{ t('properties.visual.visualProperties') }}</h4>

      <!-- 位置控制 -->
      <DualNumberField
        :label="t('properties.visual.position')"
        :first-label="t('properties.visual.positionX')"
        :second-label="t('properties.visual.positionY')"
        :first-value="visualX"
        :second-value="visualY"
        :first-min="positionLimits.minX"
        :first-max="positionLimits.maxX"
        :second-min="positionLimits.minY"
        :second-max="positionLimits.maxY"
        :step="1"
        :precision="0"
        :first-placeholder="t('properties.visual.centerFor0')"
        :second-placeholder="t('properties.visual.centerFor0')"
        @first-input="setVisualXDeferred"
        @second-input="setVisualYDeferred"
        @first-change="commitVisualXDeferredUpdate"
        @second-change="commitVisualYDeferredUpdate"
      />

      <!-- 水平对齐 -->
      <div class="property-item">
        <label>
          {{ t('properties.visual.alignHorizontal') }}
        </label>
        <div class="alignment-controls">
          <button
            @click="alignHorizontal('left')"
            class="align-btn"
            :title="t('properties.visual.left')"
          >
            <component :is="IconComponents.ALIGN_ITEM_LEFT" size="16px" />
          </button>
          <button
            @click="alignHorizontal('center')"
            class="align-btn"
            :title="t('properties.visual.center')"
          >
            <component :is="IconComponents.ALIGN_ITEM_H_CENTER" size="16px" />
          </button>
          <button
            @click="alignHorizontal('right')"
            class="align-btn"
            :title="t('properties.visual.right')"
          >
            <component :is="IconComponents.ALIGN_ITEM_RIGHT" size="16px" />
          </button>
        </div>
      </div>

      <!-- 垂直对齐 -->
      <div class="property-item">
        <label>
          {{ t('properties.visual.alignVertical') }}
        </label>
        <div class="alignment-controls">
          <button
            @click="alignVertical('top')"
            class="align-btn"
            :title="t('properties.visual.top')"
          >
            <component :is="IconComponents.ALIGN_ITEM_TOP" size="16px" />
          </button>
          <button
            @click="alignVertical('middle')"
            class="align-btn"
            :title="t('properties.visual.middle')"
          >
            <component :is="IconComponents.ALIGN_ITEM_V_CENTER" size="16px" />
          </button>
          <button
            @click="alignVertical('bottom')"
            class="align-btn"
            :title="t('properties.visual.bottom')"
          >
            <component :is="IconComponents.ALIGN_ITEM_BOTTOM" size="16px" />
          </button>
        </div>
      </div>

      <!-- 等比缩放选项 -->
      <div class="property-item">
        <label>
          {{ t('properties.visual.proportionalScale') }}
        </label>
        <input
          :checked="proportionalScale"
          @change="toggleProportionalScale"
          type="checkbox"
          class="checkbox-input"
        />
      </div>

      <DualNumberField
        :label="t('properties.visual.size')"
        :first-label="t('properties.visual.width')"
        :second-label="t('properties.visual.height')"
        :first-value="displayWidth"
        :second-value="displayHeight"
        :first-min="sizeLimits.min"
        :first-max="sizeLimits.max"
        :second-min="sizeLimits.min"
        :second-max="sizeLimits.max"
        :step="1"
        :precision="0"
        @first-input="setWidthDeferred"
        @second-input="setHeightDeferred"
        @first-change="commitWidthDeferredUpdate"
        @second-change="commitHeightDeferredUpdate"
      />

      <!-- 缩放预设 -->
      <div class="property-item">
        <label>
          {{ t('properties.visual.scalePresets') }}
        </label>
        <div class="scale-preset-controls">
          <button @click="fitToCanvas" class="preset-btn">
            {{ t('properties.visual.fitToCanvas') }}
          </button>
          <button @click="fillCanvas" class="preset-btn">
            {{ t('properties.visual.fillCanvas') }}
          </button>
        </div>
      </div>
      <!-- 旋转 -->
      <RotationField
        :label="t('properties.visual.rotation')"
        :value="rotation"
        :step="0.1"
        :precision="1"
        @rotation-input="setVisualRotationDeferred"
        @rotation-change="commitRotationDeferredUpdate"
        @number-change="setRotationDirectly"
      />

      <div class="property-item">
        <label>{{ t('properties.visual.blendMode') }}</label>
        <SearchableSelect
          class="blend-mode-select"
          :model-value="blendMode"
          :options="blendModeOptions"
          :searchable="false"
          :placeholder="t('properties.visual.blendMode')"
          @update:model-value="handleBlendModeChange"
        />
      </div>

      <!-- 混合强度 -->
      <SliderField
        :label="t('properties.visual.blendIntensity')"
        :value="blendIntensity"
        :min="0"
        :max="1"
        :step="0.01"
        :precision="2"
        slider-class="opacity-slider"
        @slider-input="setBlendIntensityDeferred"
        @slider-change="commitBlendIntensityDeferredUpdate"
        @number-change="setBlendIntensityDirectly"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useAppI18n } from '@/core/composables/useI18n'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useTransformControls } from '@/core/composables'
import { IconComponents } from '@/constants/iconComponents'
import type { BlendMode, UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { BLEND_MODE_VALUES } from '@/core/timelineitem/model/blendMode'
import SearchableSelect from '@/components/base/SearchableSelect.vue'
import DualNumberField from '@/components/properties/common/DualNumberField.vue'
import SliderField from '@/components/properties/common/SliderField.vue'
import RotationField from '@/components/properties/common/RotationField.vue'

interface Props {
  selectedTimelineItem: UnifiedTimelineItemData | null
}

const props = defineProps<Props>()
const { t } = useAppI18n()
const unifiedStore = useUnifiedStore()

const {
  visualX,
  visualY,
  displayWidth,
  displayHeight,
  rotation,
  blendIntensity,
  blendMode,
  proportionalScale,
  toggleProportionalScale,
  setVisualRotationDeferred,
  setBlendIntensityDeferred,
  setWidthDeferred,
  setHeightDeferred,
  commitRotationDeferredUpdate,
  commitBlendIntensityDeferredUpdate,
  setVisualXDeferred,
  setVisualYDeferred,
  commitVisualXDeferredUpdate,
  commitVisualYDeferredUpdate,
  commitWidthDeferredUpdate,
  commitHeightDeferredUpdate,

  fitToCanvas,
  fillCanvas,
  setRotationDirectly,
  setBlendIntensityDirectly,
  setBlendModeDirectly,

  alignHorizontal,
  alignVertical,
} = useTransformControls(computed(() => props.selectedTimelineItem))

const blendModeOptions = computed(() =>
  BLEND_MODE_VALUES.map((value) => ({
    value,
    label: t(`properties.visual.blendModes.${value}`),
  })),
)

// 位置限制
const positionLimits = computed(() => ({
  minX: -unifiedStore.videoResolution.width,
  maxX: unifiedStore.videoResolution.width,
  minY: -unifiedStore.videoResolution.height,
  maxY: unifiedStore.videoResolution.height,
}))

const sizeLimits = computed(() => ({
  min: 1,
  max: Math.max(unifiedStore.videoResolution.width, unifiedStore.videoResolution.height) * 4,
}))

const handleBlendModeChange = async (value: BlendMode) => {
  await setBlendModeDirectly(value)
}
</script>

<style scoped>
.visual-properties-group {
  width: 100%;
}

.checkbox-input {
  width: 16px;
  height: 16px;
  accent-color: var(--color-text-primary);
  cursor: pointer;
}

.alignment-controls,
.scale-preset-controls {
  display: flex;
  flex: 1;
  overflow: hidden;
  border: 1px solid var(--color-bg-hover);
  border-radius: var(--border-radius-small);
  background: var(--color-bg-secondary);
}

.align-btn,
.preset-btn {
  min-width: 0;
  min-height: 24px;
  padding: var(--spacing-xs) var(--spacing-sm);
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition-property: background-color, color, opacity, transform;
  transition-duration: var(--transition-fast);
  transition-timing-function: ease-out;
  flex: 1;
}

.preset-btn {
  font-size: var(--font-size-sm);
  white-space: nowrap;
}

.align-btn + .align-btn,
.preset-btn + .preset-btn {
  border-left: 1px solid rgba(255, 255, 255, 0.1);
}

.align-btn:hover:not(:disabled),
.preset-btn:hover:not(:disabled) {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
}

.align-btn:active:not(:disabled),
.preset-btn:active:not(:disabled) {
  background: var(--color-bg-active);
  transform: scale(0.96);
}

.align-btn:focus-visible,
.preset-btn:focus-visible {
  outline: 1px solid var(--color-border-hover);
  outline-offset: -1px;
}

.align-btn:disabled,
.preset-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
  color: var(--color-text-muted);
}

.align-btn svg {
  width: 14px;
  height: 14px;
}

.blend-mode-select {
  flex: 1;
}
</style>

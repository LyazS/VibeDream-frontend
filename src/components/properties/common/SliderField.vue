<template>
  <div class="property-item">
    <label>{{ label }}</label>
    <div class="slider-number-controls">
      <SliderInput
        :model-value="value"
        :disabled="disabled"
        :min="min"
        :max="max"
        :step="step"
        :slider-class="sliderClass"
        @input="(nextValue) => $emit('slider-input', nextValue)"
        @change="$emit('slider-change')"
      />
      <NumberInput
        :model-value="value"
        :disabled="disabled"
        :step="step"
        :precision="precision"
        :min="numberMin === null ? undefined : (numberMin ?? min)"
        :max="numberMax === null ? undefined : (numberMax ?? max)"
        :show-controls="false"
        :placeholder="placeholder"
        input-class="scale-input"
        @change="(nextValue) => $emit('number-change', nextValue)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import NumberInput from '@/components/base/NumberInput.vue'
import SliderInput from '@/components/base/SliderInput.vue'

withDefaults(
  defineProps<{
    label: string
    disabled?: boolean
    value: number
    min: number
    max: number
    step: number
    precision: number
    sliderClass?: string
    placeholder?: string
    numberMin?: number | null
    numberMax?: number | null
  }>(),
  {
    disabled: false,
    sliderClass: undefined,
    placeholder: undefined,
    numberMin: undefined,
    numberMax: undefined,
  },
)

defineEmits<{
  (e: 'slider-input', value: number): void
  (e: 'slider-change'): void
  (e: 'number-change', value: number): void
}>()
</script>

<style scoped>
.slider-number-controls {
  display: flex;
  align-items: center;
  gap: var(--spacing-xs);
  flex: 1;
  min-width: 0;
  container-type: inline-size;
}

@container (max-width: 184px) {
  .slider-number-controls :deep(.slider-container) {
    display: none;
  }
}

:deep(.scale-input) {
  width: 120px;
}
</style>

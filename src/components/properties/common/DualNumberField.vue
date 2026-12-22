<template>
  <div class="property-item">
    <label>{{ label }}</label>
    <div class="position-controls">
      <div class="position-input-group">
        <span class="position-label">{{ firstLabel }}</span>
        <NumberInput
          :model-value="firstValue"
          :disabled="disabled"
          :min="firstMin"
          :max="firstMax"
          :step="step"
          :precision="precision"
          :realtime="true"
          :placeholder="firstPlaceholder"
          @input="$emit('first-input', $event)"
          @change="$emit('first-change', $event)"
        />
      </div>
      <div class="position-input-group">
        <span class="position-label">{{ secondLabel }}</span>
        <NumberInput
          :model-value="secondValue"
          :disabled="disabled"
          :min="secondMin"
          :max="secondMax"
          :step="step"
          :precision="precision"
          :realtime="true"
          :placeholder="secondPlaceholder"
          @input="$emit('second-input', $event)"
          @change="$emit('second-change', $event)"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import NumberInput from '@/components/base/NumberInput.vue'

withDefaults(
  defineProps<{
    label: string
    disabled?: boolean
    firstLabel: string
    secondLabel: string
    firstValue: number
    secondValue: number
    firstMin?: number
    firstMax?: number
    secondMin?: number
    secondMax?: number
    step: number
    precision: number
    firstPlaceholder?: string
    secondPlaceholder?: string
  }>(),
  {
    firstPlaceholder: undefined,
    secondPlaceholder: undefined,
  },
)

defineEmits<{
  (e: 'first-input', value: number): void
  (e: 'second-input', value: number): void
  (e: 'first-change', value: number): void
  (e: 'second-change', value: number): void
}>()
</script>

<style scoped>
.position-controls {
  display: flex;
  gap: var(--spacing-xs);
  align-items: center;
  flex: 1;
  min-width: 0;
}

.position-input-group {
  display: flex;
  align-items: center;
  gap: var(--spacing-xs);
  flex: 1;
  min-width: 0;
}

.position-label {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  min-width: 12px;
}
</style>

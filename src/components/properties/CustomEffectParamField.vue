<template>
  <KeyframedRotationField
    v-if="definition.type === 'angle'"
    :label="label"
    :value="numberValue"
    :step="stepValue"
    :precision="precisionValue"
    :reset-value="resetValue"
    :number-min="definition.min"
    :number-max="definition.max"
    :show-keyframe-controls="false"
    @rotation-input="handleNumberPreview"
    @rotation-change="handleNumberCommit"
    @number-change="handleNumberCommit"
  />
  <KeyframedSliderField
    v-else-if="definition.type === 'number' && hasRange"
    :label="label"
    :value="numberValue"
    :min="definition.min ?? 0"
    :max="definition.max ?? 100"
    :step="stepValue"
    :precision="precisionValue"
    :show-keyframe-controls="false"
    slider-class="effect-param-slider"
    @slider-input="handleNumberPreview"
    @slider-change="handleSliderChange"
    @number-change="handleNumberCommit"
  />
  <div v-else-if="definition.type === 'number'" class="property-item">
    <label :title="definition.description">{{ label }}</label>
    <NumberInput
      :model-value="numberValue"
      :min="definition.min"
      :max="definition.max"
      :step="stepValue"
      :precision="precisionValue"
      :unit="definition.unit"
      :realtime="true"
      :show-controls="false"
      input-class="effect-param-number-input"
      @input="handleNumberPreview"
      @change="handleNumberCommit"
    />
  </div>
  <div v-else-if="definition.type === 'boolean'" class="property-item">
    <label :title="definition.description">{{ label }}</label>
    <NSwitch :value="booleanValue" @update:value="handleBooleanChange" />
  </div>
  <div v-else-if="definition.type === 'enum'" class="property-item">
    <label :title="definition.description">{{ label }}</label>
    <SearchableSelect
      class="effect-param-select"
      :model-value="enumValue"
      :options="definition.options ?? []"
      :searchable="false"
      :placeholder="label"
      @update:model-value="handleEnumChange"
    />
  </div>
  <CustomEffectSlotField
    v-else-if="definition.type === 'texture'"
    :item-id="itemId"
    :param-key="paramKey"
    :definition="definition"
    :model-value="modelValue"
    @commit="$emit('commit', $event)"
  />
  <div v-else class="property-item">
    <label :title="definition.description">{{ label }}</label>
    <NInput
      class="effect-param-text"
      :value="textDraft"
      size="small"
      @update:value="handleTextInput"
      @blur="handleTextCommit"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NInput, NSwitch } from 'naive-ui'
import NumberInput from '@/components/base/NumberInput.vue'
import SearchableSelect from '@/components/base/SearchableSelect.vue'
import KeyframedRotationField from '@/components/properties/common/KeyframedRotationField.vue'
import KeyframedSliderField from '@/components/properties/common/KeyframedSliderField.vue'
import CustomEffectSlotField from '@/components/properties/CustomEffectSlotField.vue'
import type {
  CustomEffectParamDefinition,
  CustomEffectParamValue,
} from '@/core/custom-effects/types'

interface Props {
  /** 效果项 id，纹理槽位需要用它写回 effectParams。 */
  itemId: string
  paramKey: string
  definition: CustomEffectParamDefinition
  modelValue: CustomEffectParamValue | undefined
}

const props = defineProps<Props>()

const emit = defineEmits<{
  (e: 'preview', value: CustomEffectParamValue): void
  (e: 'commit', value: CustomEffectParamValue): void
}>()

const label = computed(() => props.definition.label?.trim() || props.paramKey)
const hasRange = computed(
  () => typeof props.definition.min === 'number' && typeof props.definition.max === 'number',
)
const numberValue = computed(() =>
  typeof props.modelValue === 'number'
    ? props.modelValue
    : typeof props.definition.default === 'number'
      ? props.definition.default
      : 0,
)
const booleanValue = computed(() =>
  typeof props.modelValue === 'boolean'
    ? props.modelValue
    : typeof props.definition.default === 'boolean'
      ? props.definition.default
      : false,
)
const enumValue = computed(() =>
  typeof props.modelValue === 'string'
    ? props.modelValue
    : typeof props.definition.default === 'string'
      ? props.definition.default
      : '',
)
const stepValue = computed(() => {
  if (props.definition.step !== undefined) return props.definition.step
  if (props.definition.precision !== undefined) {
    return 1 / 10 ** props.definition.precision
  }
  return props.definition.type === 'angle' ? 0.1 : 1
})
const precisionValue = computed(() => {
  if (props.definition.precision !== undefined) return props.definition.precision
  return stepValue.value < 1 ? 2 : 0
})
const resetValue = computed(() =>
  typeof props.definition.default === 'number' ? props.definition.default : 0,
)

const lastPreviewNumber = ref(numberValue.value)
const textDraft = ref(typeof props.modelValue === 'string' ? props.modelValue : '')

watch(numberValue, (value) => {
  lastPreviewNumber.value = value
})
watch(
  () => props.modelValue,
  (value) => {
    if (typeof value === 'string') textDraft.value = value
  },
)

function handleNumberPreview(value: number): void {
  lastPreviewNumber.value = value
  emit('preview', value)
}

function handleNumberCommit(value: number): void {
  lastPreviewNumber.value = value
  emit('commit', value)
}

function handleSliderChange(): void {
  emit('commit', lastPreviewNumber.value)
}

function handleBooleanChange(value: boolean): void {
  emit('commit', value)
}

function handleEnumChange(value: string): void {
  emit('commit', value)
}

function handleTextInput(value: string): void {
  textDraft.value = value
  emit('preview', value)
}

function handleTextCommit(): void {
  emit('commit', textDraft.value)
}
</script>

<style scoped>
.effect-param-select,
.effect-param-text {
  flex: 1;
  min-width: 0;
}
</style>

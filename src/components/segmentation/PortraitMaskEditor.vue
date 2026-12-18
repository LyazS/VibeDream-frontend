<template>
  <MaskEditor
    v-bind="props"
    kind="portrait"
    :model-options="models"
    :compare="compare"
    @close="emit('close')"
  >
    <template #tools="{ hasLayers }">
      <p v-if="!hasLayers">{{ t('portraitTip') }}</p>
    </template>
    <template #compare="{ disabled }">
      <label class="row">
        <input v-model="compare" type="checkbox" :disabled="disabled" />
        {{ t('compare') }}
      </label>
    </template>
  </MaskEditor>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import MaskEditor from './MaskEditor.vue'
import type { MaskEditorProps, ModelOption } from './maskEditorTypes'
import { useMaskText } from './text'

const props = defineProps<MaskEditorProps>()
const emit = defineEmits<{ close: [] }>()
const t = useMaskText()
const compare = ref(true)
const models: ModelOption[] = [
  { value: 'rvm-mobilenetv3', label: 'RVM MobileNetV3' },
  { value: 'rvm-resnet50', label: 'RVM ResNet50' },
]
</script>

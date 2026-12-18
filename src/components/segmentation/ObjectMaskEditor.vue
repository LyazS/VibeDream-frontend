<template>
  <MaskEditor
    v-bind="props"
    kind="object"
    :model-options="models"
    :tool="tool"
    @close="emit('close')"
  >
    <template #tools="{ editing, preserving, locked, hasPoints, clear }">
      <template v-if="editing">
        <div class="row tools">
          <HoverButton
            v-for="key in ['keep', 'exclude', 'box'] as const"
            :key="key"
            :class="tool === key ? 'chosen' : ''"
            :aria-pressed="tool === key"
            :disabled="locked"
            @click="tool = key"
            >{{ t(key) }}</HoverButton
          >
          <span class="space" />
          <HoverButton variant="small" :disabled="locked || !hasPoints" @click="clear">
            {{ ui('clear') }}
          </HoverButton>
        </div>
        <p>{{ preserving ? t('correctionTip') : tool === 'box' ? ui('boxHint') : t('tip') }}</p>
      </template>
    </template>
    <template #anchors="{ locked, previous, next, seek }">
      <div class="navigation">
        <HoverButton
          variant="small"
          :disabled="locked || previous === undefined"
          @click="previous !== undefined && seek(previous)"
        >
          {{ ui('prevAnchor') }}
        </HoverButton>
        <HoverButton
          variant="small"
          :disabled="locked || next === undefined"
          @click="next !== undefined && seek(next)"
        >
          {{ ui('nextAnchor') }}
        </HoverButton>
      </div>
    </template>
  </MaskEditor>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import HoverButton from '@/components/base/HoverButton.vue'
import { useTrackingText } from '@/components/tracking/text'
import MaskEditor from './MaskEditor.vue'
import type { MaskEditorProps, ModelOption, SelectionTool } from './maskEditorTypes'
import { useMaskText } from './text'

const props = defineProps<MaskEditorProps>()
const emit = defineEmits<{ close: [] }>()
const t = useMaskText()
const ui = useTrackingText()
const tool = ref<SelectionTool>('keep')
const models: ModelOption[] = [
  { value: 'edgetam', label: 'EdgeTAM' },
  { value: 'sam2.1-bplus', label: 'SAM 2.1 Hiera Base Plus' },
]
</script>
<style scoped src="../tracking/analysisModal.css"></style>
<style scoped>
.tools {
  flex-wrap: wrap;
}
</style>

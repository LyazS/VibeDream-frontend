<template>
  <UniversalModal
    :show="show"
    :title="t('media.newCustomEffect')"
    :confirm-text="t('media.confirm')"
    :cancel-text="t('media.cancel')"
    :confirm-disabled="!effectName.trim()"
    width="min(620px, 92vw)"
    @close="handleClose"
    @confirm="handleConfirm"
    @cancel="handleClose"
  >
    <div class="custom-effect-form">
      <ModalFormField :label="t('media.customEffectNameLabel')" input-id="custom-effect-name">
        <input
          id="custom-effect-name"
          ref="inputRef"
          v-model="effectName"
          type="text"
          :placeholder="t('media.customEffectNamePlaceholder')"
          @keyup.enter="handleConfirm"
        />
      </ModalFormField>

      <div class="preset-field">
        <span class="preset-label">{{ t('media.customEffectPresetLabel') }}</span>
        <div class="preset-grid" role="radiogroup">
          <button
            v-for="preset in CUSTOM_EFFECT_PRESETS"
            :key="preset.id"
            type="button"
            class="preset-card"
            :class="{ selected: selectedPresetId === preset.id }"
            role="radio"
            :aria-checked="selectedPresetId === preset.id"
            @click="selectedPresetId = preset.id"
          >
            <span class="preset-name">{{ t(preset.nameKey) }}</span>
            <span class="preset-description">{{ t(preset.descriptionKey) }}</span>
          </button>
        </div>
      </div>
    </div>
  </UniversalModal>
</template>

<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import UniversalModal from './UniversalModal.vue'
import ModalFormField from '@/components/base/ModalFormField.vue'
import { useAppI18n } from '@/core/composables/useI18n'
import {
  CUSTOM_EFFECT_PRESETS,
  DEFAULT_CUSTOM_EFFECT_PRESET_ID,
} from '@/core/custom-effects/templates'

const { t } = useAppI18n()

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'confirm', value: { name: string; presetId: string }): void
}>()

const effectName = ref('')
const selectedPresetId = ref(DEFAULT_CUSTOM_EFFECT_PRESET_ID)
const inputRef = ref<HTMLInputElement>()

function reset(): void {
  effectName.value = ''
  selectedPresetId.value = DEFAULT_CUSTOM_EFFECT_PRESET_ID
}

function handleClose() {
  reset()
  emit('close')
}

function handleConfirm() {
  if (!effectName.value.trim()) return
  emit('confirm', {
    name: effectName.value.trim(),
    presetId: selectedPresetId.value,
  })
}

watch(
  () => props.show,
  (visible) => {
    if (!visible) return
    reset()
    nextTick(() => inputRef.value?.focus())
  },
)
</script>

<style scoped>
.custom-effect-form {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.preset-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.preset-label {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.preset-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.preset-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.35);
  /* 卡片是 button，不能靠 inherit：body 默认文字色是黑色，深色卡片上会看不见。 */
  color: var(--color-text-primary);
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease;
}

.preset-card:hover {
  border-color: rgba(196, 181, 253, 0.65);
  background: rgba(76, 29, 149, 0.22);
}

.preset-card.selected {
  border-color: #a78bfa;
  background: rgba(109, 40, 217, 0.28);
  box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.45);
}

.preset-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.preset-description {
  font-size: 11px;
  line-height: 1.4;
  color: var(--color-text-secondary);
}
</style>

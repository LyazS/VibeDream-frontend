<template>
  <UniversalModal
    :show="show"
    :title="t('media.textFile.new')"
    :confirm-text="t('media.textFile.create')"
    :cancel-text="t('media.cancel')"
    :confirm-disabled="confirmDisabled"
    width="460px"
    @close="handleClose"
    @cancel="handleClose"
    @confirm="handleConfirm"
  >
    <div class="create-text-modal">
      <ModalFormField :label="t('media.textFile.nameLabel')" input-id="text-file-name">
        <input
          id="text-file-name"
          ref="inputRef"
          v-model="fileName"
          type="text"
          spellcheck="false"
          :placeholder="t('media.textFile.namePlaceholder')"
          @keyup.enter="handleConfirm"
        />
      </ModalFormField>

      <ModalFormField :label="t('media.textFile.formatLabel')">
        <div class="format-options" role="radiogroup">
          <button
            v-for="option in formatOptions"
            :key="option.ext"
            type="button"
            role="radio"
            class="format-option"
            :class="{ 'is-active': selectedExt === option.ext }"
            :aria-checked="selectedExt === option.ext"
            @click="selectedExt = option.ext"
          >
            {{ option.label }}
          </button>
        </div>
      </ModalFormField>

      <div class="file-name-preview">
        <span class="file-name-preview__label">{{ t('media.textFile.previewLabel') }}</span>
        <span class="file-name-preview__value" :class="{ 'is-placeholder': !fileName.trim() }">
          {{ fileNamePreview }}
        </span>
      </div>

      <p v-if="validationMessage" class="error-message">{{ validationMessage }}</p>
    </div>
  </UniversalModal>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import UniversalModal from './UniversalModal.vue'
import ModalFormField from '@/components/base/ModalFormField.vue'
import { useAppI18n } from '@/core/composables/useI18n'
import { useUnifiedStore } from '@/core/unifiedStore'
import {
  TEXT_FILE_DEFINITIONS,
  TEXT_FILE_EXTENSIONS,
  resolveCreateTextFileName,
  type TextFileExtension,
} from '@/core/text-assets/textFileDefinitions'

interface Props {
  show: boolean
  currentDirectoryId: string
}

interface Emits {
  (e: 'close'): void
  (e: 'confirm', value: { name: string; ext: TextFileExtension }): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { t } = useAppI18n()
const unifiedStore = useUnifiedStore()

const fileName = ref('')
const selectedExt = ref<TextFileExtension>('.json')
const inputRef = ref<HTMLInputElement>()

const formatOptions = computed(() =>
  TEXT_FILE_EXTENSIONS.map((ext) => ({
    ext,
    label: t(TEXT_FILE_DEFINITIONS[ext].typeLabelKey),
  })),
)

const resolution = computed(() => resolveCreateTextFileName(fileName.value, selectedExt.value))

const nameValidation = computed(() => {
  if (!resolution.value.ok || !props.currentDirectoryId) return null
  return unifiedStore.validateLibraryItemName(resolution.value.name, props.currentDirectoryId)
})

const validationMessage = computed(() => {
  if (!fileName.value.trim()) return ''
  const current = resolution.value
  if (!current.ok) {
    return t(
      current.code === 'extension_mismatch'
        ? 'media.textFile.extensionMismatch'
        : 'media.textFile.invalidName',
    )
  }
  if (nameValidation.value && !nameValidation.value.ok) {
    return nameValidation.value.code === 'duplicate_name'
      ? t('media.duplicateName')
      : nameValidation.value.error
  }
  return ''
})

const confirmDisabled = computed(
  () => !fileName.value.trim() || !resolution.value.ok || !nameValidation.value?.ok,
)

const fileNamePreview = computed(() => {
  if (!fileName.value.trim()) return `${t('media.textFile.namePlaceholder')}${selectedExt.value}`
  return resolution.value.ok ? resolution.value.name : `${fileName.value}${selectedExt.value}`
})

function handleClose(): void {
  fileName.value = ''
  selectedExt.value = '.json'
  emit('close')
}

function handleConfirm(): void {
  if (confirmDisabled.value || !resolution.value.ok) return
  emit('confirm', { name: resolution.value.name, ext: selectedExt.value })
}

watch(
  () => props.show,
  (show) => {
    if (!show) return
    fileName.value = ''
    selectedExt.value = '.json'
    nextTick(() => {
      inputRef.value?.focus()
      inputRef.value?.select()
    })
  },
)
</script>

<style scoped>
.create-text-modal {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
}

.format-options {
  display: flex;
  gap: var(--spacing-sm);
}

.format-option {
  flex: 1;
  min-height: 34px;
  border: 1px solid var(--color-border-primary);
  border-radius: var(--border-radius-small);
  background-color: var(--color-bg-secondary);
  color: var(--color-text-secondary);
  font: inherit;
  font-size: var(--font-size-sm);
  cursor: pointer;
  transition-property: color, background-color, border-color;
  transition-duration: var(--transition-fast);
}

.format-option:hover {
  border-color: var(--color-border-hover);
  color: var(--color-text-primary);
}

.format-option.is-active {
  border-color: var(--color-primary);
  background-color: rgba(76, 175, 80, 0.16);
  color: var(--color-text-primary);
}

.file-name-preview {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-md);
  padding: var(--spacing-sm) var(--spacing-md);
  border-radius: var(--border-radius-small);
  background-color: var(--color-bg-quaternary);
}

.file-name-preview__label {
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
}

.file-name-preview__value {
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  font-family: 'Courier New', monospace;
  overflow-wrap: anywhere;
  text-align: right;
}

.file-name-preview__value.is-placeholder {
  color: var(--color-text-tertiary);
}

.error-message {
  margin: 0;
  color: var(--color-status-error, #ff6b6b);
  font-size: var(--font-size-sm);
}
</style>

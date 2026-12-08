<template>
  <UniversalModal
    :show="show"
    :title="modalTitle"
    :loading="saving"
    :closable="!saving"
    :show-close="!saving"
    :mask-closable="!saving"
    :esc-closable="!saving"
    width="min(900px, 92vw)"
    max-height="82vh"
    custom-class="text-asset-editor-modal"
    @close="requestClose"
    @cancel="requestClose"
  >
    <div class="text-editor-shell">
      <div v-if="loading" class="editor-state">
        <component :is="IconComponents.LOADING" size="20px" class="spin" />
        <span>{{ t('media.textFile.loading') }}</span>
      </div>

      <template v-else>
        <div v-if="loadError" class="load-warning">
          <component :is="IconComponents.WARNING" size="16px" />
          <span>{{ loadError }}</span>
          <n-button size="tiny" secondary @click="reload">{{ t('media.textFile.retry') }}</n-button>
        </div>

        <textarea
          ref="textareaRef"
          v-model="draft"
          class="text-editor-textarea"
          spellcheck="false"
          wrap="off"
          :disabled="saving"
          :aria-label="modalTitle"
        ></textarea>

        <p v-if="saveError" class="editor-error">{{ saveError }}</p>
      </template>
    </div>

    <template #footer>
      <div class="text-editor-footer">
        <span class="editor-hint">{{ t('media.textFile.saveHint') }}</span>
        <div class="editor-actions">
          <HoverButton variant="large" :disabled="saving" @click="requestClose">
            {{ t('media.cancel') }}
          </HoverButton>
          <HoverButton
            variant="large"
            :disabled="saving || loading"
            :title="t('media.textFile.save')"
            @click="save"
          >
            {{ saving ? t('media.textFile.saving') : t('media.textFile.save') }}
          </HoverButton>
        </div>
      </div>
    </template>
  </UniversalModal>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton } from 'naive-ui'
import UniversalModal from './UniversalModal.vue'
import HoverButton from '@/components/base/HoverButton.vue'
import { useAppI18n } from '@/core/composables/useI18n'
import { useUnifiedStore } from '@/core/unifiedStore'
import { assetRuntimeStore } from '@/core/asset/runtimeStore'
import { IconComponents } from '@/constants/iconComponents'
import { getTextFileTypeLabelKey } from '@/core/text-assets/textFileDefinitions'

interface Props {
  show: boolean
  assetId: string | null
}

const props = defineProps<Props>()
const emit = defineEmits<{ (e: 'close'): void }>()
const { t } = useAppI18n()
const unifiedStore = useUnifiedStore()

const draft = ref('')
const baseline = ref('')
const loading = ref(false)
const saving = ref(false)
const loadError = ref('')
const saveError = ref('')
const revision = ref<string | null>(null)
const textareaRef = ref<HTMLTextAreaElement>()
let loadToken = 0

const asset = computed(() => (props.assetId ? unifiedStore.getTextAsset(props.assetId) : undefined))
const dirty = computed(() => draft.value !== baseline.value)
/** 工具写入或撤销后由运行时递增；编辑器据此重新读盘，但不丢弃未保存草稿。 */
const contentVersion = computed(() =>
  props.assetId ? assetRuntimeStore.getContentVersion(props.assetId) : 0,
)
const modalTitle = computed(() => {
  if (!asset.value) return t('media.textFile.edit')
  return `${asset.value.name}  ·  ${t(getTextFileTypeLabelKey(asset.value.ext))}${dirty.value ? ' *' : ''}`
})

async function initialize(assetId: string): Promise<void> {
  const token = ++loadToken
  loading.value = true
  saveError.value = ''
  loadError.value = ''

  // 每次打开都读盘；失败即报错，不回退到任何缓存副本。
  const result = await unifiedStore.ensureTextContent(assetId)
  if (token !== loadToken) return

  baseline.value = result.success ? result.content : ''
  revision.value = result.success ? result.revision : null
  draft.value = baseline.value
  if (!result.success) loadError.value = result.error
  loading.value = false
  await nextTick()
  textareaRef.value?.focus()
}

function reload(): void {
  if (props.assetId) void initialize(props.assetId)
}

function close(): void {
  loadToken++
  draft.value = ''
  baseline.value = ''
  revision.value = null
  saveError.value = ''
  loadError.value = ''
  loading.value = false
  emit('close')
}

function requestClose(): void {
  if (saving.value) return
  if (!dirty.value) {
    close()
    return
  }

  unifiedStore.dialogWarning({
    title: t('media.textFile.unsavedTitle'),
    content: t('media.textFile.unsavedMessage'),
    positiveText: t('media.textFile.discard'),
    negativeText: t('media.textFile.keepEditing'),
    draggable: true,
    onPositiveClick: () => close(),
  })
}

async function save(): Promise<void> {
  if (saving.value || loading.value || !props.assetId) return
  saving.value = true
  saveError.value = ''
  const result = await unifiedStore.saveTextContent(props.assetId, draft.value, {
    expectedRevision: revision.value,
  })
  saving.value = false
  if (!result.success) {
    saveError.value = result.error
    return
  }

  revision.value = result.revision
  baseline.value = draft.value
  unifiedStore.messageSuccess(
    t('media.textFile.saveSuccess', { name: asset.value?.name ?? props.assetId }),
  )
}

function handleKeydown(event: KeyboardEvent): void {
  if (!props.show) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    void save()
  }
}

watch(
  () => [props.show, props.assetId] as const,
  ([show, assetId]) => {
    if (show && assetId) void initialize(assetId)
    else if (!show) close()
  },
  { immediate: true },
)

watch(contentVersion, () => {
  if (!props.show || !props.assetId || saving.value || dirty.value) return
  void initialize(props.assetId)
})

onMounted(() => window.addEventListener('keydown', handleKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', handleKeydown))
</script>

<style scoped>
.text-editor-shell {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-sm);
  min-height: 320px;
}

.editor-state {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--spacing-sm);
  min-height: 320px;
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.load-warning {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
  padding: var(--spacing-sm) var(--spacing-md);
  border-radius: var(--border-radius-small);
  background-color: rgba(255, 107, 107, 0.1);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.load-warning svg {
  color: var(--color-warning);
  flex-shrink: 0;
}

.text-editor-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 52vh;
  padding: var(--spacing-md);
  border: 1px solid var(--color-border-primary);
  border-radius: var(--border-radius-small);
  background-color: var(--color-bg-quaternary);
  color: var(--color-text-primary);
  caret-color: var(--color-text-primary);
  font-family: 'Courier New', monospace;
  font-size: var(--font-size-sm);
  line-height: 1.55;
  resize: vertical;
  white-space: pre;
  overflow: auto;
  tab-size: 2;
}

.text-editor-textarea:focus {
  outline: none;
  border-color: var(--color-primary);
}

.text-editor-textarea:disabled {
  opacity: 0.7;
}

.editor-error {
  margin: 0;
  color: var(--color-warning);
  font-size: var(--font-size-sm);
}

.text-editor-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-lg);
}

.editor-hint {
  color: var(--color-text-hint);
  font-size: var(--font-size-xs);
}

.editor-actions {
  display: flex;
  align-items: center;
  gap: var(--spacing-lg);
}

.spin {
  animation: text-editor-spin 1s linear infinite;
}

@keyframes text-editor-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
}
</style>

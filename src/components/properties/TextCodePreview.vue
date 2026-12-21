<template>
  <div class="text-code-preview">
    <div v-if="status === 'idle' || status === 'loading'" class="preview-state">
      <component :is="IconComponents.LOADING" size="18px" class="spin" />
      <span>{{ t('media.textFile.loading') }}</span>
    </div>

    <div v-else-if="status === 'missing'" class="preview-state is-error">
      <component :is="IconComponents.WARNING" size="18px" />
      <span>{{ t('media.textFile.missing') }}</span>
      <n-button size="tiny" secondary @click="retry">{{ t('media.textFile.retry') }}</n-button>
    </div>

    <div v-else-if="status === 'error'" class="preview-state is-error">
      <component :is="IconComponents.WARNING" size="18px" />
      <span>{{ errorMessage || t('media.textFile.loadFailed') }}</span>
      <n-button size="tiny" secondary @click="retry">{{ t('media.textFile.retry') }}</n-button>
    </div>

    <template v-else>
      <div v-if="status === 'saving'" class="saving-hint">
        <component :is="IconComponents.LOADING" size="14px" class="spin" />
        <span>{{ t('media.textFile.saving') }}</span>
      </div>
      <div class="code-surface">
        <pre class="code-block"><code class="hljs" v-html="highlightedContent"></code></pre>
      </div>
      <div v-if="isEmpty" class="empty-hint">{{ t('media.textFile.empty') }}</div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { NButton } from 'naive-ui'
import hljs from 'highlight.js/lib/core'
import glslLanguage from 'highlight.js/lib/languages/glsl'
import jsonLanguage from 'highlight.js/lib/languages/json'
import javascriptLanguage from 'highlight.js/lib/languages/javascript'
import markdownLanguage from 'highlight.js/lib/languages/markdown'
import { useAppI18n } from '@/core/composables/useI18n'
import { assetRuntimeStore } from '@/core/asset/runtimeStore'
import { useUnifiedStore } from '@/core/unifiedStore'
import { IconComponents } from '@/constants/iconComponents'
import { TEXT_FILE_DEFINITIONS } from '@/core/text-assets/textFileDefinitions'
import type { TextLibraryAssetData } from '@/core/text-assets/types'
import 'highlight.js/styles/github-dark.css'

hljs.registerLanguage('json', jsonLanguage)
hljs.registerLanguage('markdown', markdownLanguage)
hljs.registerLanguage('javascript', javascriptLanguage)
hljs.registerLanguage('glsl', glslLanguage)

interface Props {
  asset: TextLibraryAssetData
}

const props = defineProps<Props>()
const { t } = useAppI18n()
const unifiedStore = useUnifiedStore()

const content = ref('')
const runtimeState = computed(() => assetRuntimeStore.getState(props.asset.id))
const status = computed(() => runtimeState.value.contentStatus)
const errorMessage = computed(() => runtimeState.value.errorMessage)
const isEmpty = computed(() => status.value === 'ready' && content.value === '')

const highlightedContent = computed(() => {
  if (props.asset.ext === '.txt') return escapeHtml(content.value)

  const language = TEXT_FILE_DEFINITIONS[props.asset.ext].language
  if (!hljs.getLanguage(language)) return escapeHtml(content.value)
  return hljs.highlight(content.value, { language, ignoreIllegals: true }).value
})

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

let loadToken = 0

/**
 * 正文只在本组件作用域内存在。每次加载都读盘，`retry` 因此能读到磁盘最新内容。
 * 保存完成（saving 结束）后重新读取一次，避免预览停留在旧正文。
 */
function load(options: { keepContent?: boolean } = {}): void {
  const token = ++loadToken
  if (!options.keepContent) content.value = ''
  void unifiedStore.ensureTextContent(props.asset.id).then((result) => {
    if (token !== loadToken) return
    content.value = result.success ? result.content : ''
  })
}

function retry(): void {
  load()
}

watch(
  () => props.asset.id,
  () => load(),
  { immediate: true },
)

watch(
  () => status.value,
  (next, previous) => {
    if (previous === 'saving') load({ keepContent: next === 'ready' })
  },
)

onBeforeUnmount(() => {
  loadToken++
  content.value = ''
})
</script>

<style scoped>
.text-code-preview {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-xs);
}

.preview-state {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
  min-height: 72px;
  padding: var(--spacing-md);
  border: 1px solid var(--color-border-primary);
  border-radius: var(--border-radius-small);
  background-color: var(--color-bg-quaternary);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.preview-state.is-error {
  color: var(--color-text-secondary);
}

.preview-state.is-error svg {
  color: var(--color-warning);
}

.saving-hint {
  display: flex;
  align-items: center;
  gap: var(--spacing-xs);
  color: var(--color-text-hint);
  font-size: var(--font-size-xs);
}

.code-surface {
  max-height: 360px;
  overflow: auto;
  border: 1px solid var(--color-border-primary);
  border-radius: var(--border-radius-small);
  background-color: var(--color-bg-quaternary);
}

.code-block {
  margin: 0;
  padding: var(--spacing-md);
  font-family: 'Courier New', monospace;
  font-size: var(--font-size-sm);
  line-height: 1.55;
  color: var(--color-text-primary);
  white-space: pre;
  tab-size: 2;
}

.code-block code {
  font: inherit;
}

.empty-hint {
  color: var(--color-text-hint);
  font-size: var(--font-size-xs);
  font-style: italic;
}

.spin {
  animation: text-preview-spin 1s linear infinite;
}

@keyframes text-preview-spin {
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

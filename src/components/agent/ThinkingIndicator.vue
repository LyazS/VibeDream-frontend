<template>
  <div v-if="status === 'thinking'" class="thinking-indicator">
    <button
      type="button"
      class="thinking-indicator__toggle"
      :aria-expanded="expanded"
      :aria-controls="contentId"
      @click="toggle"
    >
      <span class="thinking-indicator__label" role="status" aria-live="polite">
        {{ t(showPreview ? 'aiPanel.agentStatus.thinkingPrefix' : 'aiPanel.agentStatus.thinking') }}
      </span>
      <span v-if="!preview" class="thinking-indicator__ellipsis" aria-hidden="true">.....</span>
      <span v-else-if="showPreview" class="thinking-indicator__preview" aria-hidden="true">
        <span ref="outgoing" class="thinking-indicator__outgoing"></span>
        <span ref="previewText" class="thinking-indicator__text">{{ preview }}</span>
      </span>
      <component
        v-if="preview"
        :is="IconComponents.DROPDOWN"
        size="15px"
        class="thinking-indicator__arrow"
        aria-hidden="true"
      />
    </button>
    <div
      v-show="expanded && preview"
      :id="contentId"
      ref="body"
      class="thinking-indicator__content"
      tabindex="0"
      role="region"
      :aria-label="t('common.chat.reasoning')"
      aria-live="off"
    >
      {{ expanded ? reasoning : '' }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { IconComponents } from '@/constants/iconComponents'
import { useAppI18n } from '@/core/composables/useI18n'

const props = withDefaults(
  defineProps<{
    status: 'thinking' | 'completed'
    reasoning?: string
    modelCallId?: string
  }>(),
  { reasoning: '' },
)

const { t } = useAppI18n()
const emit = defineEmits<{ toggle: [] }>()
const contentId = useId()
const expanded = ref(false)
const body = ref<HTMLElement>()

const previewLimit = 512
const preview = ref('')
const showPreview = computed(() => !expanded.value && !!preview.value)
const previewText = ref<HTMLElement>()
const outgoing = ref<HTMLElement>()
let previousPreview = ''
let previewHeight = 0

// 长推理只在清理预览缓存时定位当前行。逐字截掉开头会让后面的每一行都跟着挪动。
function lastPreviewLine() {
  const element = previewText.value
  const text = element?.firstChild
  const viewport = element?.parentElement
  if (!text || !viewport) return preview.value
  const { top, height } = viewport.getBoundingClientRect()
  // 清理后只剩一行，下一次排版按一行的高度判断是否换行。
  previewHeight = height
  const range = document.createRange()
  range.selectNodeContents(text)
  let start = 0
  let end = range.endOffset
  while (start < end) {
    const mid = Math.floor((start + end) / 2)
    range.setStart(text, mid)
    if (range.getBoundingClientRect().top < top) start = mid + 1
    else end = mid
  }
  return preview.value.slice(start)
}

watch(
  [() => props.reasoning.trimEnd(), () => props.modelCallId],
  ([text, callId], [previous, previousCallId]) => {
    const appending = previous && callId === previousCallId && text.startsWith(previous)
    const delta = appending ? text.slice(previous.length) : text
    let prefix = appending ? preview.value : ''
    if (prefix && prefix.length + delta.length > previewLimit) prefix = lastPreviewLine()
    previousPreview = prefix
    preview.value = (prefix + delta).slice(-previewLimit).replace(/\s+/g, ' ').trimStart()
  },
  { immediate: true },
)

// 只在文本自然换行时切换。行内追加不重播动画，面板宽度变化时直接重排。
watch([previewText, () => props.modelCallId], ([element], _, onCleanup) => {
  const old = outgoing.value
  if (!element || !old || typeof ResizeObserver === 'undefined') return
  let width: number | undefined
  let enter: Animation | undefined
  let leave: Animation | undefined
  const observer = new ResizeObserver(([entry]) => {
    const box = entry.contentRect
    const wrapped = width === box.width && previewHeight > 0 && box.height > previewHeight
    width = box.width
    previewHeight = box.height
    if (!wrapped || !previousPreview || enter?.playState === 'running') return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    old.textContent = previousPreview
    leave = old.animate(
      [
        { transform: 'translateY(0)', opacity: 1 },
        { transform: 'translateY(-1lh)', opacity: 0 },
      ],
      { duration: 130, easing: 'ease-out' },
    )
    leave.onfinish = () => {
      old.textContent = ''
    }
    enter = element.animate([{ opacity: 0 }, { opacity: 1 }], {
      delay: 55,
      duration: 145,
      easing: 'ease-out',
      fill: 'backwards',
    })
  })
  observer.observe(element)
  onCleanup(() => {
    observer.disconnect()
    enter?.cancel()
    leave?.cancel()
    old.textContent = ''
  })
})

function toggle() {
  expanded.value = !expanded.value
  emit('toggle')
}

watch(
  () => props.status,
  (status) => {
    if (status !== 'thinking') expanded.value = false
  },
)

watch(
  [expanded, () => props.modelCallId, () => props.reasoning],
  async ([open, callId], [wasOpen, previousCallId]) => {
    if (!open) return
    const element = body.value
    if (
      wasOpen &&
      callId === previousCallId &&
      element &&
      element.scrollHeight - element.scrollTop - element.clientHeight >= 32
    )
      return
    await nextTick()
    if (expanded.value && body.value) body.value.scrollTop = body.value.scrollHeight
  },
)
</script>

<style scoped>
.thinking-indicator {
  align-self: flex-start;
  flex-shrink: 0;
  max-width: 100%;
  min-width: 0;
  background: var(--color-bg-secondary);
  border-radius: 12px;
  width: 100%;
  color: var(--color-text-secondary);
  font-size: 14px;
  line-height: 1.4;
  -webkit-font-smoothing: antialiased;
}

.thinking-indicator__toggle {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 40px;
  padding: 12px 16px;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font: inherit;
  font-variant-numeric: tabular-nums;
  text-align: start;
  white-space: nowrap;
  cursor: pointer;
}

.thinking-indicator__label {
  flex-shrink: 0;
}

.thinking-indicator__preview {
  flex: 1;
  min-width: 0;
  position: relative;
  /* 让浏览器按实际字宽换行，预览窗口始终只露出最后一行。 */
  display: flex;
  align-items: flex-end;
  height: 1lh;
  overflow: hidden;
  margin-inline-end: 0.3em;
  white-space: normal;
  line-break: anywhere;
}

.thinking-indicator__text {
  width: 100%;
}

.thinking-indicator__outgoing {
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  opacity: 0;
}

.thinking-indicator__arrow {
  flex-shrink: 0;
  margin-inline-start: auto;
  color: #98a2ae;
  transition: transform var(--transition-fast);
}

.thinking-indicator__toggle[aria-expanded='true'] .thinking-indicator__arrow {
  transform: rotate(180deg);
}

.thinking-indicator__toggle:hover {
  color: var(--color-text-primary);
}

.thinking-indicator__toggle:focus-visible,
.thinking-indicator__content:focus-visible {
  outline: 2px solid var(--color-accent-primary);
  outline-offset: 2px;
}

.thinking-indicator__content {
  max-height: 220px;
  padding: 0 16px 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: var(--font-size-base);
  line-height: 1.65;
}

.thinking-indicator__ellipsis {
  display: inline-block;
  margin-inline-start: 2px;
  width: 5ch;
  overflow: hidden;
  white-space: nowrap;
  animation: thinking-ellipsis 1.6s step-end infinite;
}

@keyframes thinking-ellipsis {
  0%,
  11.11% {
    width: 1ch;
  }
  22.22% {
    width: 2ch;
  }
  33.33% {
    width: 3ch;
  }
  44.44% {
    width: 4ch;
  }
  55.56% {
    width: 5ch;
  }
  66.67% {
    width: 4ch;
  }
  77.78% {
    width: 3ch;
  }
  88.89% {
    width: 2ch;
  }
  100% {
    width: 1ch;
  }
}

@media (prefers-reduced-motion: reduce) {
  .thinking-indicator__arrow {
    transition: none;
  }

  .thinking-indicator__ellipsis {
    animation: none;
    width: 3ch;
  }
}
</style>

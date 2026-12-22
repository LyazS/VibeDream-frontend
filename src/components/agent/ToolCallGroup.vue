<template>
  <div class="tool-group">
    <div v-if="collapsible" class="tool-group__header">
      <button
        type="button"
        class="tool-group__toggle"
        :aria-expanded="expanded"
        :aria-controls="listId"
        :title="title"
        @click="toggle"
      >
        <component :is="IconComponents.TOOLS_FILL" size="16px" aria-hidden="true" />
        <span class="tool-group__title">{{ title }}</span>
      </button>
      <ToolCallDisplay
        v-if="collapsed && activeCall"
        :key="activeCall.tool_call_id"
        :item="activeCall"
        controls-only
      />
      <component
        :is="IconComponents.NEXT_KEYFRAME"
        size="14px"
        class="tool-group__arrow"
        aria-hidden="true"
      />
    </div>
    <div :id="listId" class="tool-group__list">
      <ToolCallDisplay
        v-for="call in visibleCalls"
        :key="call.tool_call_id"
        :item="call"
        :grouped="collapsible"
        @update:expanded="onDetailChange(call.tool_call_id, $event)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch, type DeepReadonly } from 'vue'
import { IconComponents } from '@/constants/iconComponents'
import type { ToolCallView } from '@/core/agent/types'
import { useAppI18n } from '@/core/composables/useI18n'
import ToolCallDisplay from './ToolCallDisplay.vue'
import { toolDisplayName } from './toolDisplayName'

const props = defineProps<{ calls: readonly DeepReadonly<ToolCallView>[]; running?: boolean }>()
const emit = defineEmits<{ toggle: [] }>()
const { t } = useAppI18n()
const listId = useId()
const collapsible = computed(() => props.calls.length >= 3)
const expanded = ref(false)
const collapsed = computed(() => collapsible.value && !expanded.value)
const visibleCalls = computed(() => (collapsed.value ? [] : props.calls))
const activeCall = computed(() =>
  props.calls.find((call) => call.status === 'running' || call.status === 'waiting'),
)

// 调用落库时会先进入队列。等待执行、等待下一次模型回复时都不切回次数。
const currentCall = computed(() => {
  if (!collapsible.value) return
  if (activeCall.value) return activeCall.value
  if (!props.running) return
  return props.calls.find((call) => call.status === 'queued') ?? props.calls.at(-1)
})

// 连续的短调用只刷新到最新描述，结束、等待回答和可停止的工具立即更新。
const MIN_TITLE_INTERVAL_MS = 300
const shownName = ref('')
let lastChange = 0
watch(
  () => currentCall.value && toolDisplayName(currentCall.value, t),
  (name, previous, onCleanup) => {
    const call = currentCall.value
    const immediate =
      !previous ||
      !call ||
      call.status === 'waiting' ||
      call.tool_name === 'read_media' ||
      call.tool_name === 'search_media'
    const update = () => {
      shownName.value = name ?? ''
      lastChange = Date.now()
    }
    const remaining = MIN_TITLE_INTERVAL_MS - (Date.now() - lastChange)
    if (immediate || remaining <= 0) return update()
    const timer = setTimeout(update, remaining)
    onCleanup(() => clearTimeout(timer))
  },
  { immediate: true },
)
const title = computed(
  () => shownName.value || t('aiPanel.toolGroup.calls', { count: props.calls.length }),
)

// 达到折叠门槛前已打开的调用详情保持可见。
const openDetails = new Set<string>()
function onDetailChange(id: string, open: boolean) {
  if (!collapsible.value) {
    if (open) openDetails.add(id)
    else openDetails.delete(id)
    expanded.value = openDetails.size > 0
  }
  emit('toggle')
}

function toggle() {
  expanded.value = !expanded.value
  openDetails.clear()
  emit('toggle')
}
</script>

<style scoped>
.tool-group__header {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 9px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.035);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
  color: #a9b1bb;
  cursor: pointer;
}

.tool-group__toggle {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 8px;
  padding: 0;
  border: 0;
  background: none;
  color: #d5dbe3;
  font: inherit;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.tool-group__title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tool-group__toggle::after {
  position: absolute;
  inset: 0;
  content: '';
}

.tool-group__header:hover {
  background: rgba(255, 255, 255, 0.065);
}

.tool-group__toggle:focus-visible {
  outline: none;
}

.tool-group__toggle:focus-visible::after {
  border-radius: 9px;
  outline: 2px solid var(--color-accent-primary);
  outline-offset: 2px;
}

.tool-group__arrow {
  flex-shrink: 0;
  margin-inline-start: auto;
  pointer-events: none;
}

.tool-group__toggle[aria-expanded='true'] ~ .tool-group__arrow {
  transform: rotate(90deg);
}

.tool-group__list {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-sm);
}

.tool-group__header + .tool-group__list:not(:empty) {
  display: block;
  margin-top: var(--spacing-sm);
  max-height: 50vh;
  overflow-y: auto;
  scrollbar-gutter: stable;
  overscroll-behavior-y: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--color-border-secondary) transparent;
}
</style>

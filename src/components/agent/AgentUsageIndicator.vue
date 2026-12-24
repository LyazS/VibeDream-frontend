<template>
  <div class="agent-usage-anchor" @mouseenter="open" @mouseleave="scheduleClose">
    <button
      ref="trigger"
      type="button"
      class="agent-usage-button"
      :aria-label="`${t('aiPanel.usage.label')} · ${t('aiPanel.usage.context')} ${percentage}`"
      aria-haspopup="dialog"
      :aria-expanded="show"
      :aria-controls="show ? tooltipId : undefined"
      @focus="open"
      @blur="scheduleClose"
      @click="focusMode"
      @keydown.tab="onTriggerTab"
    >
      <svg class="usage-ring" viewBox="0 0 24 24" aria-hidden="true">
        <circle class="usage-ring-track" cx="12" cy="12" r="9" />
        <circle
          v-if="context.ratio !== null && context.ratio > 0"
          class="usage-ring-value"
          cx="12"
          cy="12"
          r="9"
          pathLength="100"
          :stroke-dasharray="`${context.ratio * 100} 100`"
        />
      </svg>
    </button>
    <Teleport to="body">
      <Transition name="usage-tooltip">
        <div
          v-if="show"
          :id="tooltipId"
          ref="tooltip"
          class="agent-usage-detail"
          role="dialog"
          :aria-label="t('aiPanel.usage.label')"
          @focusin="open"
          @focusout="scheduleClose"
          :style="position"
          @mouseenter="open"
          @mouseleave="scheduleClose"
        >
          <div class="usage-heading">{{ t('aiPanel.usage.session') }}</div>
          <dl class="usage-calls">
            <template v-for="{ label, stats } in calls" :key="label">
              <dt>{{ label }}</dt>
              <dd class="usage-call-count">
                <span v-if="stats.failed" class="usage-failed">
                  {{ t('aiPanel.usage.failed', { count: formatCount(stats.failed) }) }}
                </span>
                <span v-if="stats.cancelled" class="usage-muted">
                  {{ t('aiPanel.usage.cancelled', { count: formatCount(stats.cancelled) }) }}
                </span>
                <span>{{ formatCount(stats.total) }}</span>
              </dd>
            </template>
          </dl>
          <dl>
            <dt>{{ t('aiPanel.usage.input') }}</dt>
            <dd>{{ formatTokens(store.agentUsage.inputTokens) }}</dd>
            <dt>{{ t('aiPanel.usage.output') }}</dt>
            <dd>{{ formatTokens(store.agentUsage.outputTokens) }}</dd>
            <dt>{{ t('aiPanel.usage.cached') }}</dt>
            <dd>{{ formatTokens(store.agentUsage.cachedInputTokens) }}</dd>
            <dt>{{ t('aiPanel.usage.context') }}</dt>
            <dd>{{ percentage }}</dd>
            <dt>{{ t('aiPanel.usage.contextTokens') }}</dt>
            <dd>
              {{ context.usedTokens === null ? '--' : formatCount(context.usedTokens) }}
              <span class="usage-muted"
                >/
                {{ context.limitTokens === null ? '--' : formatCount(context.limitTokens) }}
                Token</span
              >
            </dd>
            <dt class="usage-fee">{{ t('aiPanel.usage.cost') }}</dt>
            <dd class="usage-fee">{{ cost }}</dd>
          </dl>
          <div v-if="incomplete" class="usage-note usage-incomplete">
            {{ t('aiPanel.usage.incomplete') }}
          </div>
          <div v-if="memory.length" class="usage-memory">
            <div class="usage-heading">{{ t('aiPanel.usage.jsMemory') }}</div>
            <dl>
              <div v-for="item in memory" :key="item.key" :class="{ 'memory-high': item.high }">
                <dt>{{ t(`aiPanel.usage.${item.key}`) }}</dt>
                <dd>
                  {{ item.usedMiB === 0 && item.ratio > 0 ? '<0.1' : formatCount(item.usedMiB) }}
                  <span class="usage-muted">/ {{ item.limitMiB }} MiB</span>
                </dd>
                <dd class="memory-percent">{{ formatPercent(item.ratio) }}</dd>
                <dd class="memory-track" aria-hidden="true">
                  <div :style="{ width: `${Math.min(item.ratio, 1) * 100}%` }" />
                </dd>
              </div>
            </dl>
          </div>
          <div v-if="store.agentQueueMode" class="usage-mode">
            <span>{{ t('aiPanel.queue.label') }}</span>
            <button
              ref="modeButton"
              type="button"
              :aria-label="
                t('aiPanel.queue.toggle', { mode: t(`aiPanel.queue.${store.agentQueueMode}`) })
              "
              @click="store.toggleAgentQueueMode()"
              @keydown.tab="onModeTab"
            >
              {{ t(`aiPanel.queue.${store.agentQueueMode}`) }}
              <span aria-hidden="true">⇄</span>
            </button>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
  type CSSProperties,
} from 'vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'
import type { UsageTotal } from '@/core/agent/runtime/AgentUsage'
import { memoryMetrics } from '@/core/agent/ptc/memory'

const store = useUnifiedStore()
const { t, locale } = useAppI18n()
const tooltipId = useId()
const show = ref(false)
const trigger = ref<HTMLButtonElement>()
const tooltip = ref<HTMLDivElement>()
const modeButton = ref<HTMLButtonElement>()
const position = ref<CSSProperties>({ visibility: 'hidden' })
let closeTimer: ReturnType<typeof setTimeout> | undefined
const context = computed(() => store.agentContextUsage)
const memory = computed(() =>
  show.value && store.agentJsMemory ? memoryMetrics(store.agentJsMemory) : [],
)
const calls = computed(() => {
  if (!show.value) return []
  const { model, script, subcall } = store.agentCallStats
  return [
    { label: t('aiPanel.usage.modelCalls'), stats: model },
    { label: t('aiPanel.usage.scriptCalls'), stats: script },
    { label: t('aiPanel.usage.subcalls'), stats: subcall },
  ]
})
const percentFormat = computed(
  () => new Intl.NumberFormat(locale.value, { style: 'percent', maximumFractionDigits: 1 }),
)
const percentage = computed(() =>
  context.value.ratio === null
    ? t('aiPanel.usage.unknown')
    : percentFormat.value.format(context.value.ratio),
)
function formatPercent(ratio: number) {
  return ratio > 0 && ratio < 0.001 ? '<0.1%' : percentFormat.value.format(ratio)
}
const incomplete = computed(() => Object.values(store.agentUsage).some((total) => !total.complete))
const cost = computed(() => {
  const total = store.agentUsage.chargedAmount
  if (total.value === null) return '--'
  const [whole, fraction = ''] = total.value.split('.')
  return `${total.complete ? '' : '≥ '}¥${whole}.${fraction.padEnd(2, '0')}`
})
function formatCount(value: number) {
  return new Intl.NumberFormat(locale.value).format(value)
}
function formatTokens(total: UsageTotal<number>) {
  if (total.value === null) return '--'
  return `${total.complete ? '' : '≥ '}${formatCount(total.value)}`
}
function updatePosition() {
  if (!show.value || !trigger.value || !tooltip.value) return
  const button = trigger.value.getBoundingClientRect()
  const detail = tooltip.value.getBoundingClientRect()
  const left = Math.max(
    12,
    Math.min(button.right - detail.width, window.innerWidth - detail.width - 12),
  )
  // 矮窗口中让统计内容滚动，浮层不能盖住圆环和停止按钮。
  const above = button.top - 20
  const below = window.innerHeight - button.bottom - 20
  position.value = {
    left: `${left}px`,
    ...(above >= below
      ? { bottom: `${window.innerHeight - button.top + 8}px` }
      : { top: `${button.bottom + 8}px` }),
    maxHeight: `${Math.max(above, below)}px`,
    visibility: 'visible',
  }
}
function open() {
  clearTimeout(closeTimer)
  if (!show.value) position.value.visibility = 'hidden'
  show.value = true
}
async function focusMode() {
  open()
  await nextTick()
  modeButton.value?.focus()
}
// 浮层挂载在 body，Tab 顺序仍跟随输入框内的圆环。
function onTriggerTab(event: KeyboardEvent) {
  if (event.shiftKey || !show.value || !modeButton.value) return
  event.preventDefault()
  modeButton.value.focus()
}
function onModeTab(event: KeyboardEvent) {
  if (event.shiftKey) event.preventDefault()
  trigger.value?.focus()
}
function close() {
  clearTimeout(closeTimer)
  show.value = false
}
function scheduleClose() {
  clearTimeout(closeTimer)
  closeTimer = setTimeout(() => {
    if (trigger.value?.matches(':hover, :focus') || tooltip.value?.matches(':hover, :focus-within'))
      return
    close()
  }, 120)
}
function handlePointerDown(event: PointerEvent) {
  if (
    !trigger.value?.contains(event.target as Node) &&
    !tooltip.value?.contains(event.target as Node)
  )
    close()
}
function handleKeydown(event: KeyboardEvent) {
  if (!show.value || event.key !== 'Escape') return
  if (tooltip.value?.contains(document.activeElement)) trigger.value?.focus()
  close()
}
watch([show, () => store.agentUsage, context, calls, memory], updatePosition, {
  deep: true,
  flush: 'post',
})
onMounted(() => {
  window.addEventListener('resize', updatePosition)
  window.addEventListener('scroll', updatePosition, true)
  document.addEventListener('pointerdown', handlePointerDown)
  document.addEventListener('keydown', handleKeydown)
})
onBeforeUnmount(() => {
  clearTimeout(closeTimer)
  window.removeEventListener('resize', updatePosition)
  window.removeEventListener('scroll', updatePosition, true)
  document.removeEventListener('pointerdown', handlePointerDown)
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<style scoped>
.agent-usage-button {
  width: 40px;
  height: 40px;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  transition: color var(--transition-fast);
}
.agent-usage-button:hover {
  color: var(--color-text-secondary);
}
.agent-usage-button:focus-visible {
  outline: 2px solid var(--color-accent-secondary);
  outline-offset: -5px;
}
.usage-ring {
  box-sizing: content-box;
  width: 18px;
  height: 18px;
  padding: 5px;
  border-radius: 50%;
  fill: none;
  stroke-width: 3;
  transition: background-color var(--transition-fast);
}
.agent-usage-button:hover .usage-ring {
  background: rgba(255, 255, 255, 0.04);
}
.usage-ring-track {
  stroke: rgba(255, 255, 255, 0.12);
}
.usage-ring-value {
  stroke: currentColor;
  stroke-linecap: round;
  transform: rotate(-90deg);
  transform-origin: center;
  transition: stroke-dasharray 180ms ease;
}
.agent-usage-detail {
  position: fixed;
  z-index: 3000;
  box-sizing: border-box;
  width: 296px;
  max-width: calc(100vw - 24px);
  max-height: calc(100dvh - 24px);
  overflow-y: auto;
  padding: 14px 16px;
  border-radius: var(--border-radius-large);
  background: var(--color-bg-secondary);
  color: var(--color-text-primary);
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, 0.06),
    0 12px 32px rgba(0, 0, 0, 0.3),
    0 3px 10px rgba(0, 0, 0, 0.18);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}
.usage-muted,
.usage-note,
dt,
.usage-heading {
  color: var(--color-text-tertiary);
}
.usage-note {
  font-size: 11px;
}
.usage-heading {
  margin-bottom: 8px;
  color: var(--color-text-primary);
  font-weight: 600;
}
dl {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 6px 12px;
  margin: 0;
}
dd {
  margin: 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.usage-calls {
  grid-template-columns: max-content minmax(0, 1fr);
  margin-bottom: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.usage-call-count {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: flex-end;
  gap: 0 10px;
}
.usage-call-count > :last-child {
  min-width: 2ch;
  font-weight: 600;
}
.usage-failed {
  color: #fca5a5;
}
.usage-fee {
  margin-top: 4px;
  padding-top: 8px;
  box-shadow: 0 -1px 0 rgba(255, 255, 255, 0.06);
}
.usage-incomplete {
  margin-top: 8px;
}
.usage-mode,
.usage-memory {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.usage-mode {
  position: sticky;
  bottom: -14px;
  margin-bottom: -14px;
  padding-bottom: 14px;
  background: var(--color-bg-secondary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.usage-mode button {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.05);
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.usage-mode button:hover {
  background: rgba(255, 255, 255, 0.1);
}
.usage-mode button:focus-visible {
  outline: 2px solid var(--color-accent-secondary);
}
.usage-memory dl {
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}
.usage-memory dl > div {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 3.5em;
  gap: 4px 8px;
  --memory-color: var(--color-accent-secondary);
}
.usage-memory .memory-high {
  --memory-color: var(--color-warning);
}
.memory-percent {
  font-weight: 600;
}
.memory-track {
  grid-column: 1 / -1;
  height: 3px;
  background: rgba(255, 255, 255, 0.1);
  border-radius: 2px;
  overflow: hidden;
}
.memory-track > div {
  height: 100%;
  background: var(--memory-color);
  border-radius: inherit;
}
.memory-high .memory-percent {
  color: var(--memory-color);
}
.usage-tooltip-enter-active,
.usage-tooltip-leave-active {
  transition:
    opacity 120ms ease,
    transform 120ms ease;
}
.usage-tooltip-leave-active {
  pointer-events: none;
}
.usage-tooltip-enter-from,
.usage-tooltip-leave-to {
  opacity: 0;
  transform: translateY(3px);
}
@media (prefers-reduced-motion: reduce) {
  .usage-ring-value,
  .usage-tooltip-enter-active,
  .usage-tooltip-leave-active {
    transition: none;
  }
}
</style>

<template>
  <div
    :class="
      controlsOnly
        ? 'tool-activity'
        : ['tool-call-display', { 'tool-call-display--grouped': grouped }]
    "
  >
    <div
      v-if="!controlsOnly || canCancelToolExecution"
      :class="!controlsOnly && 'tool-header tool-header--interactive'"
      @click="!controlsOnly && toggleExpand()"
    >
      <template v-if="!controlsOnly">
        <div class="status-dot" :data-status="item.status"></div>
        <component v-if="!grouped" :is="IconComponents.TOOLS_FILL" size="16px" class="tool-icon" />
        <button
          type="button"
          class="tool-title"
          :aria-expanded="isExpanded"
          :aria-label="`${displayName} · ${t(`aiPanel.toolStatus.${item.status}`)}`"
        >
          {{ displayName }}
        </button>
      </template>
      <button
        v-if="canCancelToolExecution"
        type="button"
        class="tool-stop-button"
        :title="t('aiPanel.toolsState.stop')"
        :aria-label="t('aiPanel.toolsState.stop')"
        @click.stop="handleCancelToolExecution"
      >
        <component :is="IconComponents.STOP" size="12px" />
      </button>
      <component
        v-if="!controlsOnly"
        :is="isExpanded ? IconComponents.DROPDOWN : IconComponents.ARROW_RIGHT"
        size="14px"
        class="expand-icon"
      />
    </div>

    <div
      v-if="showProgress"
      class="tool-progress"
      :class="{ 'tool-progress--script': item.tool_name === 'run_js' }"
    >
      <div
        class="tool-progress-track"
        role="progressbar"
        :aria-label="displayName"
        :aria-valuenow="progressPercent"
      >
        <div
          class="tool-progress-fill"
          :class="{
            'tool-progress-fill--active': isProgressActive,
            'tool-progress-fill--indeterminate': progressPercent === undefined,
          }"
          :style="progressPercent === undefined ? undefined : { width: `${progressPercent}%` }"
        ></div>
      </div>
    </div>

    <div v-if="isExpanded" class="tool-params-expanded">
      <p class="tool-status">{{ t(`aiPanel.toolStatus.${item.status}`) }}</p>
      <IndexingRuntimeCard v-if="progressState" :state="progressState" />
      <ToolScriptPreview
        v-if="script !== undefined && item.args.mode !== 'file'"
        :source="script"
        :format="item.status === 'completed'"
      />
      <pre v-else>{{ script ?? formattedArgs }}</pre>

      <!-- 根据结果中的图片部件展示观察图，所有工具共用该入口。 -->
      <div v-if="resultImages.length" class="tool-result-images">
        <AgentImage
          v-for="image in resultImages"
          :key="image.attachmentId"
          :attachment-id="image.attachmentId"
          class="tool-result-image"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import AgentImage from './AgentImage.vue'
import ToolScriptPreview from './ToolScriptPreview.vue'
import { toolDisplayName } from './toolDisplayName'
import { useUnifiedStore } from '@/core/unifiedStore'
import { getPtcProgress } from '@/core/agent/ptc/progress'
import { MessagePartType, type ToolCallView } from '@/core/agent/types'
import { computed, ref, watch } from 'vue'
import 'github-markdown-css/github-markdown.css'
import { useAppI18n } from '@/core/composables/useI18n'
import { IconComponents } from '@/constants/iconComponents'
import IndexingRuntimeCard from './IndexingRuntimeCard.vue'
import { useReadMediaExecutionState } from '@/core/agent/tools/readMedia'
import { useSearchMediaExecutionState } from '@/core/agent/tools/searchMedia'
import { getSceneDetectionProgress } from '@/core/agent/tools/sceneDetectionProgress'
import { cancelToolExecution } from '@/core/agent/tools/cancellation'

const props = defineProps<{
  item: ToolCallView
  grouped?: boolean
  controlsOnly?: boolean
}>()
const emit = defineEmits<{ 'update:expanded': [expanded: boolean] }>()

const store = useUnifiedStore()
const resultImages = computed(
  () =>
    store.agentToolResults[props.item.tool_call_id]?.parts.filter(
      (part) => part.type === MessagePartType.IMAGE,
    ) ?? [],
)
const { t } = useAppI18n()
const isExpanded = ref(false)

const script = computed(() => {
  const { tool_name, args } = props.item
  return tool_name === 'run_js' && typeof args.script === 'string' ? args.script : undefined
})
const formattedArgs = computed(() => JSON.stringify(props.item.args, null, 2))
const readMediaExecutionState = useReadMediaExecutionState(props.item.tool_call_id)
const searchMediaExecutionState = useSearchMediaExecutionState(props.item.tool_call_id)
const progressState = computed(
  () => readMediaExecutionState.value ?? searchMediaExecutionState.value,
)
const analysisProgress = computed(() => {
  const { status, tool_name, tool_call_id } = props.item
  if (status !== 'running') return undefined
  if (tool_name === 'detect_scenes') return getSceneDetectionProgress(tool_call_id)
  if (tool_name === 'run_js') return getPtcProgress(tool_call_id)
  return undefined
})
const hasProgressState = computed(() => !!analysisProgress.value || !!progressState.value)
const isProgressActive = computed(() => !!analysisProgress.value || !!progressState.value?.active)

const canCancelToolExecution = computed(() => {
  if (
    props.item.tool_name === 'read_media' &&
    !!readMediaExecutionState.value?.active &&
    !!readMediaExecutionState.value?.canCancel
  ) {
    return true
  }

  if (
    props.item.tool_name === 'search_media' &&
    !!searchMediaExecutionState.value?.active &&
    !!searchMediaExecutionState.value?.canCancel
  ) {
    return true
  }

  return false
})

// 快速完成的子调用不在组名下闪现进度条，手动展开和可停止的工具仍立即显示。
const showProgress = ref(false)
watch(
  [hasProgressState, canCancelToolExecution],
  ([hasProgress, canCancel], _, onCleanup) => {
    if (!hasProgress || !props.controlsOnly || canCancel) {
      showProgress.value = hasProgress
      return
    }
    const timer = setTimeout(() => {
      showProgress.value = true
    }, 250)
    onCleanup(() => clearTimeout(timer))
  },
  { immediate: true },
)

const progressPercent = computed(() => {
  if (analysisProgress.value) return analysisProgress.value.percent

  const readState = readMediaExecutionState.value
  if (readState) {
    if (readState.totalCount <= 0) return 0
    const resolvedCount = readState.completedCount + readState.failedCount
    const ratio = resolvedCount / readState.totalCount
    if (!readState.active) {
      return Math.max(0, Math.min(100, ratio * 100))
    }

    return Math.max(12, Math.min(92, ratio * 100))
  }

  const searchState = searchMediaExecutionState.value
  if (searchState) {
    if (searchState.currentStage === 'indexing' && searchState.indexingTotalCount > 0) {
      const ratio = searchState.indexingResolvedCount / searchState.indexingTotalCount
      if (!searchState.active) {
        return Math.max(0, Math.min(100, ratio * 100))
      }

      return Math.max(12, Math.min(92, ratio * 100))
    }

    if (searchState.totalSteps <= 0) return 0
    const ratio = searchState.completedSteps / searchState.totalSteps
    if (!searchState.active) {
      return Math.max(0, Math.min(100, ratio * 100))
    }

    return Math.max(12, Math.min(92, ratio * 100))
  }

  return 0
})

const displayName = computed(() => toolDisplayName(props.item, t))

const toggleExpand = () => {
  isExpanded.value = !isExpanded.value
  emit('update:expanded', isExpanded.value)
}

const handleCancelToolExecution = async () => {
  await cancelToolExecution(props.item.tool_name, props.item.tool_call_id)
}
</script>

<style scoped>
/* 折叠时复用分组标题的空间，仅保留停止按钮与进度。 */
.tool-activity {
  display: contents;
}

.tool-activity .tool-progress {
  position: absolute;
  inset: auto 0 2px;
  pointer-events: none;
  height: 4px;
  margin: 0;
}

.tool-result-images {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 8px 0;
}

.tool-result-images .tool-result-image {
  width: 180px;
  height: 112px;
  aspect-ratio: auto;
}

.tool-call-display {
  margin: 0;
  padding: 0;
  border-radius: 0;
  background: transparent;
  width: 100%;
  box-sizing: border-box;
}

.tool-header {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 32px;
  padding: 6px 9px;
  border-radius: 9px;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.024) 0%, rgba(255, 255, 255, 0.013) 100%),
    rgba(255, 255, 255, 0.008);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.035),
    0 4px 12px rgba(0, 0, 0, 0.075);
  user-select: none;
  transition:
    transform var(--transition-fast),
    background-color var(--transition-fast),
    box-shadow var(--transition-fast);
}

.tool-header--interactive {
  cursor: pointer;
}

.tool-header--interactive:hover {
  transform: translateY(-1px);
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.03) 0%, rgba(255, 255, 255, 0.016) 100%),
    rgba(255, 255, 255, 0.01);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.045),
    0 8px 18px rgba(0, 0, 0, 0.1),
    0 0 0 1px rgba(255, 255, 255, 0.02);
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background-color: #10b981;
  flex-shrink: 0;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.1);
}
.status-dot[data-status='running'],
.status-dot[data-status='waiting'] {
  background-color: var(--color-accent-secondary);
  box-shadow: none;
}
.status-dot[data-status='failed'] {
  background-color: var(--color-error);
  box-shadow: none;
}
.status-dot[data-status='queued'],
.status-dot[data-status='unknown'] {
  background-color: var(--color-text-secondary);
  box-shadow: none;
}
.tool-status {
  margin: 0 0 8px;
  font-size: 11px;
  color: var(--color-text-secondary);
}

.tool-icon {
  flex-shrink: 0;
  color: #a9b1bb;
}

.tool-title {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
  text-align: start;
  font-family: inherit;
  overflow-wrap: anywhere;
  font-weight: 600;
  font-size: 12px;
  line-height: 1.35;
  color: #d5dbe3;
  text-wrap: balance;
  -webkit-font-smoothing: antialiased;
}

.tool-call-display--grouped .tool-header {
  min-height: 40px;
  gap: 10px;
  padding-left: 14px;
  background: none;
  box-shadow: none;
  transform: none;
}

.tool-call-display--grouped .tool-header:hover,
.tool-call-display--grouped .tool-header:focus-within {
  background: rgba(255, 255, 255, 0.04);
}

.tool-call-display--grouped .tool-title {
  font-weight: 500;
  text-wrap: pretty;
}

.tool-stop-button {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border: none;
  background: rgba(239, 68, 68, 0.12);
  color: #fca5a5;
  border-radius: 999px;
  width: 22px;
  height: 22px;
  padding: 0;
  cursor: pointer;
  box-shadow:
    0 0 0 1px rgba(239, 68, 68, 0.2),
    0 4px 10px rgba(0, 0, 0, 0.09);
  transition:
    transform var(--transition-fast),
    box-shadow var(--transition-fast),
    background-color var(--transition-fast),
    color var(--transition-fast);
}

.tool-stop-button::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 40px;
  height: 40px;
  transform: translate(-50%, -50%);
}

.tool-stop-button:hover {
  background: rgba(239, 68, 68, 0.18);
  color: #fecaca;
  box-shadow:
    0 0 0 1px rgba(239, 68, 68, 0.24),
    0 7px 14px rgba(0, 0, 0, 0.12);
}

.tool-stop-button:active {
  transform: scale(0.96);
}

.tool-progress {
  margin-top: 5px;
  padding: 0 10px;
}

/* 脚本内可能多次开始和结束分镜检测，进度条放在标题底部，不撑高卡片。 */
.tool-progress--script {
  position: relative;
  height: 0;
  margin-top: 0;
  pointer-events: none;
}

.tool-progress--script .tool-progress-track {
  position: absolute;
  inset: auto 10px 1px;
  width: auto;
}

.tool-progress-track {
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.07);
  overflow: hidden;
  box-shadow: inset 0 1px 1px rgba(0, 0, 0, 0.18);
}

.tool-progress-fill {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, rgba(16, 185, 129, 0.75) 0%, rgba(52, 211, 153, 1) 100%);
  transition: width 0.25s ease;
}

.tool-progress-fill--active {
  background-size: 200% 100%;
  animation: tool-progress-pulse 1.4s linear infinite;
}

.tool-progress-fill--indeterminate {
  width: 35%;
  animation: tool-progress-slide 1.2s ease-in-out infinite alternate;
}

@keyframes tool-progress-slide {
  to {
    transform: translateX(185%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .tool-progress-fill--indeterminate {
    animation: none;
    width: 100%;
    opacity: 0.5;
  }
}

@keyframes tool-progress-pulse {
  from {
    background-position: 200% 0;
  }
  to {
    background-position: 0 0;
  }
}

.expand-icon {
  flex-shrink: 0;
  color: #98a2ae;
  transition:
    transform var(--transition-fast),
    color var(--transition-fast);
}

.tool-params-expanded {
  margin-top: 5px;
  padding: 9px 11px;
  background:
    linear-gradient(180deg, rgba(0, 0, 0, 0.2) 0%, rgba(0, 0, 0, 0.16) 100%), rgba(0, 0, 0, 0.12);
  border-radius: 9px;
  font-size: 11px;
  overflow-x: auto;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
}

.tool-params-expanded pre {
  margin: 0;
  color: #adb3bd;
  white-space: pre-wrap;
  word-break: break-all;
  font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', monospace;
  line-height: 1.5;
}
</style>

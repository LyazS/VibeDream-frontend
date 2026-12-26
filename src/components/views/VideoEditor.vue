<template>
  <div ref="editor" class="video-editor-view">
    <!-- 顶部栏组件 -->
    <EditorTopBar ref="topBar" />
    <button v-if="isAgentEval" class="eval-workspace-export" @click="exportEvalWorkspace">
      导出评估工程
    </button>

    <!-- 视频编辑器主体 -->
    <div
      class="editor-content"
      :class="{ 'loading-hidden': unifiedStore.showProjectLoadingProgress || loadError !== '' }"
    >
      <VideoPreviewEngine
        ref="engine"
        :isAIChatPanelVisible="unifiedStore.isChatPanelVisible"
        @update:isAIChatPanelVisible="unifiedStore.setChatPanelVisible"
      />
    </div>

    <!-- 加载进度覆盖层 -->
    <LoadingOverlay
      :visible="unifiedStore.showProjectLoadingProgress"
      :title="t('editor.loading')"
      :stage="unifiedStore.projectLoadingStage"
      :progress="unifiedStore.projectLoadingProgress"
      :details="unifiedStore.projectLoadingDetails"
      :tipText="t('editor.loadTip')"
      :showTitle="true"
      :showStage="true"
      :showProgress="true"
      :showDetails="true"
      :showTips="true"
    />

    <!-- 打开工程失败：在页面上说明原因，不再静默跳回列表 -->
    <div v-if="loadError" class="editor-error">
      <h2 class="editor-error-title">{{ t('editor.loadFailed') }}</h2>
      <p class="editor-error-message">{{ loadError }}</p>
      <button class="editor-error-back" @click="backToProjects">
        {{ t('editor.backToProject') }}
      </button>
    </div>
  </div>
  <AgentDoodle
    v-if="editor && enabledApiCapabilities.has('agent') && !loadError"
    :editor="editor"
    ref="doodle"
    @attached="focusAgent"
  />
</template>

<script setup lang="ts">
import { nextTick, provide, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRoute } from 'vue-router'
import { useUnifiedStore } from '@/core/unifiedStore'
import { openDoodleKey } from '@/components/agent/doodle/openDoodle'
import AgentDoodle from '@/components/agent/doodle/AgentDoodle.vue'
import { enabledApiCapabilities } from '@/config/apiCapabilities'
import VideoPreviewEngine from '@/components/panels/VideoPreviewEngine.vue'
import EditorTopBar from '@/components/panels/EditorTopBar.vue'
import LoadingOverlay from '@/components/base/LoadingOverlay.vue'
import { useKeyboardShortcuts } from '@/core/composables/useKeyboardShortcuts'
import { useTimelineItemOperations } from '@/core/composables/useTimelineItemOperations'
import { useAppI18n } from '@/core/composables/useI18n'

const route = useRoute()
const unifiedStore = useUnifiedStore()
const { t } = useAppI18n()
const isAgentEval = import.meta.env.VITE_AGENT_EVAL === 'true'

// 打开工程是整页跳转，一个页面只对应一个工程；路由参数即本次加载的唯一工程 ID。
const routeProjectId = route.params.projectId
const projectId = typeof routeProjectId === 'string' ? routeProjectId : ''
const loadError = ref('')
let closed = false

function exportEvalWorkspace() {
  void import('@/core/evaluation/browserHarness').then(({ downloadEvalWorkspace }) =>
    downloadEvalWorkspace(projectId),
  )
}

function backToProjects() {
  window.location.href = '/'
}

const doodle = useTemplateRef('doodle')
if (enabledApiCapabilities.has('agent')) provide(openDoodleKey, () => doodle.value?.open())
async function focusAgent() {
  engine.value?.showAgent()
  await nextTick()
  editor.value?.querySelector<HTMLTextAreaElement>('.chat-textarea')?.focus({ preventScroll: true })
}

const editor = useTemplateRef('editor')
const engine = useTemplateRef('engine')
const topBar = useTemplateRef('topBar')
const { removeSelectedTimelineItems } = useTimelineItemOperations()

useKeyboardShortcuts(
  {
    undo: () => unifiedStore.undo(),
    redo: () => unifiedStore.redo(),
    deleteSelection: removeSelectedTimelineItems,
    save: () => topBar.value?.saveProject(),
    export: () => topBar.value?.exportProject(),
  },
  () => unifiedStore.isProjectTimelineReady && !loadError.value,
)

onMounted(async () => {
  console.log('📂 [LIFECYCLE] VideoEditor 开始打开工程:', projectId)

  if (!projectId) {
    console.error('❌ [LIFECYCLE] VideoEditor 缺少项目ID参数')
    loadError.value = t('editor.missingProjectId')
    return
  }

  unifiedStore.disableAutoSave()
  try {
    // 必须先恢复项目设置（工程 ID、分辨率和目录配置），再恢复项目内容。
    // Vue 不会等待异步生命周期钩子，拆成 onBeforeMount / onMounted 两段并行执行时，
    // 素材恢复会读到尚未写入的工程 ID，被误判为「工程已切换」。
    await unifiedStore.preloadProjectSettings(projectId)
    if (closed) return
    await unifiedStore.loadProjectContent(projectId)
    if (closed) return
    unifiedStore.enableAutoSave()
    console.log('✅ [LIFECYCLE] 工程打开完成:', unifiedStore.projectName)
  } catch (error) {
    console.error('❌ [LIFECYCLE] 打开工程失败:', error)
    loadError.value = error instanceof Error ? error.message : String(error)
    unifiedStore.messageError(t('editor.loadFailed'))
  }

  console.log('🔄 [LIFECYCLE] VideoEditor.onMounted 完成')
})

onUnmounted(() => {
  closed = true
  unifiedStore.leaveAgentProject()
  // 禁用自动保存（模块化版本）
  unifiedStore.disableAutoSave()
  unifiedStore.clearHistory()
})
</script>

<style scoped>
.video-editor-view {
  width: 100%;
  height: 100vh;
  display: flex;
  flex-direction: column;
  background-color: var(--color-bg-primary);
  color: var(--color-text-primary);
  position: relative;
}

.eval-workspace-export {
  position: fixed;
  top: 8px;
  left: 180px;
  z-index: 20;
  padding: 4px 8px;
  border: 1px solid var(--color-border-primary);
  border-radius: 4px;
  background: var(--color-bg-secondary);
  color: var(--color-text-primary);
  cursor: pointer;
}

.editor-content {
  flex: 1;
  overflow: hidden;
  transition: opacity 0.3s ease;
}

.editor-content.loading-hidden {
  opacity: 0;
  pointer-events: none;
}

.spinning {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.editor-error {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 32px;
  text-align: center;
  background-color: var(--color-bg-primary);
  color: var(--color-text-primary);
}

.editor-error-message {
  max-width: 560px;
  color: var(--color-text-secondary);
  word-break: break-word;
}

.editor-error-back {
  padding: 6px 16px;
  border: 1px solid var(--color-border-primary);
  border-radius: 4px;
  background-color: var(--color-bg-secondary);
  color: var(--color-text-primary);
  cursor: pointer;
}
</style>

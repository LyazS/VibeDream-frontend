<template>
  <div
    class="chat-input-wrapper"
    @paste="handlePaste"
    @dragover="handleDragOver"
    @drop="handleDrop"
  >
    <div class="chat-input-shell">
      <div v-if="draftImages.length" class="draft-images">
        <div v-for="draft in draftImages" :key="draft.id" class="draft-image">
          <button
            v-if="previews.get(draft.id)"
            type="button"
            class="draft-preview-trigger"
            :aria-label="
              draft.doodle
                ? t('aiPanel.doodle.preview', { n: draft.doodle.annotations.length })
                : draft.image?.original.fileName || t('common.chat.image')
            "
            @click="openDraftPreview(draft)"
          >
            <img :src="previews.get(draft.id)!.url" :alt="t('common.chat.image')" />
            <span v-if="draft.doodle" class="doodle-badge" aria-hidden="true">
              <RiSketching size="13px" />
              {{ draft.doodle.annotations.length }}
            </span>
          </button>
          <div
            v-else
            class="draft-image-status"
            :class="{ 'draft-image-status--failed': draft.status === 'failed' }"
            :aria-label="imageStatusLabel(draft)"
          >
            <component
              :is="draft.status === 'failed' ? IconComponents.WARNING : IconComponents.LOADING"
              size="20px"
            />
            <button
              v-if="draft.status === 'failed'"
              type="button"
              class="retry-image"
              :title="t('common.retry')"
              :aria-label="t('common.retry')"
              :disabled="!store.agentDraftEditable"
              @click="store.retryAgentDraftImage(draft.id)"
            >
              <component :is="IconComponents.REFRESH" size="18px" />
            </button>
            <span v-else>{{ imageStatusLabel(draft) }}</span>
          </div>
          <button
            type="button"
            class="remove-image"
            :title="t('common.chat.removeImage')"
            :aria-label="t('common.chat.removeImage')"
            :disabled="store.agentDraftSubmitting"
            @click="store.removeAgentDraftImage(draft.id)"
          >
            <component :is="IconComponents.CLOSE" size="16px" />
          </button>
        </div>
      </div>
      <div v-if="draftImages.length > AGENT_MAX_IMAGE_COUNT" class="image-error" role="alert">
        {{
          t('common.chat.imageCountExceeded', {
            count: draftImages.length,
            limit: AGENT_MAX_IMAGE_COUNT,
            excess: draftImages.length - AGENT_MAX_IMAGE_COUNT,
          })
        }}
      </div>
      <div v-for="draft in failedImages" :key="draft.id" class="image-error" role="alert">
        {{ t(`common.chat.${draft.error}`) }}
      </div>
      <div class="chat-input-main">
        <textarea
          v-model="inputMessage"
          class="chat-textarea"
          :placeholder="inputPlaceholder"
          :style="textareaStyle"
          autocomplete="off"
          :readonly="store.agentDraftSubmitting"
          :disabled="!store.agentDraftEditable && !store.agentDraftSubmitting"
          @input="adjustTextareaHeight"
          @keydown="handleInputKeydown"
          @compositionstart="isComposing = true"
          @compositionend="isComposing = false"
        />
        <input
          ref="fileInput"
          class="file-input"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          @change="handleFileSelection"
        />
        <div class="chat-input-actions">
          <button
            type="button"
            class="attach-image"
            :title="t('common.chat.attachImage')"
            :aria-label="t('common.chat.attachImage')"
            :disabled="!store.agentDraftEditable || draftImages.length >= AGENT_MAX_IMAGE_COUNT"
            @click="fileInput?.click()"
          >
            <component :is="IconComponents.IMAGE_SMALL" size="18px" aria-hidden="true" />
          </button>
          <button
            v-if="openDoodle"
            type="button"
            class="attach-image"
            :title="t('aiPanel.doodle.entry')"
            :aria-label="t('aiPanel.doodle.mode')"
            :disabled="!store.agentDraftEditable || draftImages.length >= AGENT_MAX_IMAGE_COUNT"
            @click="handleDoodleClick"
          >
            <RiSketching size="18px" />
          </button>
          <AgentUsageIndicator />
          <ChatSendButton
            v-if="store.agentRunning && !store.agentDraftSendable"
            :disabled="false"
            :title="t('common.chat.stop')"
            :icon="IconComponents.STOP"
            @click="store.stopAgent()"
          />
          <ChatSendButton
            v-else
            :disabled="!store.agentDraftSendable"
            :title="runningMode ? t(`aiPanel.queue.${runningMode}`) : t('common.chat.send')"
            :icon="IconComponents.SEND"
            @click="handleSend"
          />
        </div>
      </div>
    </div>
    <DoodlePreview
      v-if="selectedDoodle"
      :url="selectedDoodle.url"
      :data="selectedDoodle.data"
      @close="selectedDoodle = null"
    />
    <MediaPreview
      v-if="selectedPreview"
      :show="true"
      :source="selectedPreview"
      @close="selectedPreview = null"
    />
  </div>
</template>

<script setup lang="ts">
import { inject, ref, shallowRef, computed, nextTick, onBeforeUnmount, watch } from 'vue'
import { RiSketching } from '@remixicon/vue'
import DoodlePreview from './doodle/DoodlePreview.vue'
import { openDoodleKey } from './doodle/openDoodle'
import type { AgentDraftImage, DoodleData } from '@/core/agent/types'
import {
  AGENT_MAX_IMAGE_COUNT,
  createAgentImagePreview,
} from '@/core/agent/services/agentImageService'
import { IconComponents } from '@/constants/iconComponents'
import ChatSendButton from '@/components/base/ChatSendButton.vue'
import AgentUsageIndicator from './AgentUsageIndicator.vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'
import { getAgentErrorCode } from './agentErrorMessage'
import MediaPreview from '@/components/preview/MediaPreview.vue'
import type { MediaPreviewSource } from '@/components/preview/mediaPreview'

const { t } = useAppI18n()
const store = useUnifiedStore()
const openDoodle = inject(openDoodleKey, null)
const selectedDoodle = shallowRef<{ url: string; data: DoodleData } | null>(null)
const selectedPreview = shallowRef<MediaPreviewSource | null>(null)
function handleDoodleClick(event: MouseEvent) {
  // 弹窗会在关闭时恢复焦点。鼠标点击时先让画笔失焦，避免空格再次触发按钮。
  if (event.detail > 0 && event.currentTarget instanceof HTMLButtonElement) {
    event.currentTarget.blur()
  }
  openDoodle?.()
}
function openDraftPreview(draft: AgentDraftImage) {
  if (draft.doodle) {
    const preview = previews.value.get(draft.id)
    if (preview) selectedDoodle.value = { url: preview.url, data: draft.doodle }
    return
  }
  if (draft.status === 'ready' && draft.image)
    selectedPreview.value = {
      type: 'image',
      blob: draft.image.blob,
      name: draft.image.original.fileName,
    }
}
watch(
  () => store.agentSessionId,
  () => {
    selectedDoodle.value = null
    selectedPreview.value = null
  },
)

const inputMessage = computed({
  get: () => store.agentDraft.text,
  set: (text: string) => store.setAgentDraftText(text),
})
const fileInput = ref<HTMLInputElement>()
const draftImages = computed(() => store.agentDraft.images)
const failedImages = computed(() => draftImages.value.filter((item) => item.status === 'failed'))
const previews = shallowRef(new Map<string, ReturnType<typeof createAgentImagePreview>>())
// 编码完成时会原地更新图片状态，监听就绪项才能及时创建预览。
// 组件只负责预览 URL，切换会话或卸载组件时，草稿和原图仍归各自的会话管理。
watch(
  () => draftImages.value.filter((item) => item.status === 'ready'),
  (images) => {
    const next = new Map(previews.value)
    for (const [id, preview] of next) {
      if (images.some((item) => item.id === id)) continue
      preview.dispose()
      next.delete(id)
    }
    for (const item of images) {
      if (item.image && !next.has(item.id))
        next.set(item.id, createAgentImagePreview(item.image.blob))
    }
    previews.value = next
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  previews.value.forEach((preview) => preview.dispose())
})
function imageStatusLabel(draft: { status: AgentDraftImage['status']; error?: string }) {
  if (draft.error) return t(`common.chat.${draft.error}`)
  return t(draft.status === 'queued' ? 'common.chat.imageQueued' : 'common.processing')
}
function addImages(files: File[]) {
  if (store.addAgentDraftImages(files)?.exceededLimit) {
    store.messageWarning(t('common.chat.imageCountLimit', { count: AGENT_MAX_IMAGE_COUNT }))
  }
}
function handleFileSelection(event: Event) {
  const input = event.target as HTMLInputElement
  addImages(Array.from(input.files ?? []))
  input.value = ''
}
function handlePaste(event: ClipboardEvent) {
  const files = Array.from(event.clipboardData?.items ?? [])
    .filter((item) => item.kind === 'file')
    .flatMap((item) => {
      const file = item.getAsFile()
      return file ? [file] : []
    })
  if (files.length) {
    event.preventDefault()
    addImages(files)
  }
}
function handleDragOver(event: DragEvent) {
  if (event.dataTransfer?.types.includes('Files')) {
    event.preventDefault()
    event.stopPropagation()
  }
}
function handleDrop(event: DragEvent) {
  if (!event.dataTransfer?.files.length) return
  event.preventDefault()
  event.stopPropagation()
  addImages(Array.from(event.dataTransfer.files))
}
const isComposing = ref(false) // 跟踪输入法 composition 状态
const textareaHeight = ref(72) // 初始高度 72px (3行 × 24px)

const runningMode = computed(() => (store.agentRunning ? store.agentQueueMode : null))

// 基础行高（字体大小 + 行间距）
const LINE_HEIGHT = 24 // px
const MIN_LINES = 3
const MAX_LINES = 10

const textareaStyle = computed(() => ({
  overflowY:
    textareaHeight.value >= MAX_LINES * LINE_HEIGHT ? ('auto' as const) : ('hidden' as const),
  resize: 'none' as const,
  height: `${textareaHeight.value}px`,
  minHeight: `${MIN_LINES * LINE_HEIGHT}px`,
  maxHeight: `${MAX_LINES * LINE_HEIGHT}px`,
}))

const inputPlaceholder = computed(() => {
  return runningMode.value
    ? t(`aiPanel.queue.${runningMode.value}Hint`)
    : t('common.chat.inputPlaceholder')
})

const adjustTextareaHeight = () => {
  // 简单计算行数：根据换行符数量 + 1
  const lineBreaks = (inputMessage.value.match(/\n/g) || []).length
  const estimatedLines = lineBreaks + 1

  // 根据行数计算高度
  const newHeight = Math.min(
    Math.max(estimatedLines * LINE_HEIGHT, MIN_LINES * LINE_HEIGHT),
    MAX_LINES * LINE_HEIGHT,
  )

  textareaHeight.value = newHeight
}
watch(inputMessage, adjustTextareaHeight, { immediate: true })

const handleInputKeydown = (event: KeyboardEvent) => {
  // 组词时由输入法处理 Esc 取消候选、Enter 确认候选。
  if (isComposing.value || event.isComposing || event.keyCode === 229) return

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    const input = event.currentTarget as HTMLTextAreaElement
    input.blur()
    return
  }

  if (event.key !== 'Enter') return
  if (!event.shiftKey) {
    event.preventDefault() // 只有普通Enter才阻止默认行为
    // 键盘和发送按钮共用草稿的可发送状态，回复期间按回车不能误触停止。
    if (!event.repeat && store.agentDraftSendable) void handleSend()
  } else {
    // Shift+Enter 换行，允许默认行为，然后调整高度
    nextTick(() => {
      adjustTextareaHeight()
    })
  }
}

const handleSend = async () => {
  const draft = store.agentDraft
  try {
    await store.sendAgentDraft()
  } catch (error) {
    // 切换会话后不提示旧草稿的错误。草稿只在内存中，空间不足时应提示重试，避免刷新丢失输入。
    if (store.agentDraft !== draft) return
    const quotaExceeded = getAgentErrorCode(error) === 'QuotaExceededError'
    store.messageError(
      t(quotaExceeded ? 'common.chat.draftQuotaExceeded' : 'common.chat.draftSubmitFailed'),
    )
  }
}
</script>

<style scoped>
.chat-input-wrapper {
  margin: 8px 16px 12px 16px;
}

.chat-input-shell {
  display: flex;
  flex-direction: column;
}

.chat-input-wrapper--paused {
  margin-top: 6px;
}

.chat-input-shell--paused {
  padding: 12px 14px;
  border-radius: 10px;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.025) 0%, rgba(255, 255, 255, 0.015) 100%),
    rgba(255, 255, 255, 0.01);
  box-shadow:
    0 12px 28px rgba(0, 0, 0, 0.14),
    0 3px 10px rgba(0, 0, 0, 0.1);
}

.chat-input-main {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-xs);
  padding: 10px 0 var(--spacing-xxs);
  border-radius: 10px;
  background: linear-gradient(
    180deg,
    rgba(255, 255, 255, 0.03) 0%,
    rgba(255, 255, 255, 0.018) 100%
  );
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.04),
    0 4px 10px rgba(0, 0, 0, 0.08);
  transition:
    box-shadow var(--transition-fast),
    background-color var(--transition-fast),
    transform var(--transition-fast);
}

.chat-input-main:focus-within {
  background: linear-gradient(
    180deg,
    rgba(255, 255, 255, 0.04) 0%,
    rgba(255, 255, 255, 0.022) 100%
  );
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.06),
    0 18px 34px rgba(0, 0, 0, 0.2),
    0 8px 18px rgba(0, 0, 0, 0.14),
    0 0 0 1px rgba(255, 255, 255, 0.04),
    0 0 24px rgba(33, 150, 243, 0.1);
  transform: translateY(-2px);
}

.paused-note {
  width: 100%;
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1.5;
  text-wrap: pretty;
}

.chat-textarea {
  margin: 0 12px;
  border: none;
  outline: none;
  background: transparent;
  color: var(--color-text-primary);
  font-size: 14px;
  line-height: 1.6;
  font-family: inherit;
  overflow-y: hidden;
  resize: none;
  text-wrap: pretty;
  -webkit-font-smoothing: antialiased;
}

.file-input {
  display: none;
}
.draft-images {
  max-height: min(28vh, 264px);
  overflow-y: auto;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  padding: 4px 4px 10px 0;
}
.draft-image {
  position: relative;
  width: 80px;
  height: 80px;
  flex: 0 0 80px;
}
.draft-image-status {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  border-radius: 6px;
  background: var(--color-bg-secondary);
  color: var(--color-text-secondary);
  font-size: 11px;
}
.draft-image-status span {
  max-width: 100%;
  overflow-wrap: anywhere;
  text-align: center;
}
.draft-image-status--failed {
  box-sizing: border-box;
  padding-bottom: 40px;
}
.retry-image {
  position: absolute;
  left: 20px;
  bottom: 0;
}
.draft-preview-trigger,
.draft-preview-trigger img {
  width: 100%;
  height: 100%;
  border-radius: 6px;
}
.draft-preview-trigger {
  display: block;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: zoom-in;
}
.draft-preview-trigger:focus-visible {
  outline: 2px solid var(--color-accent-primary);
  outline-offset: 2px;
}
.draft-preview-trigger img {
  display: block;
  object-fit: cover;
}
.remove-image,
.attach-image,
.retry-image {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}
.remove-image,
.retry-image {
  color: var(--color-text-primary);
  background: var(--color-bg-secondary);
  transition:
    transform 120ms,
    background-color 120ms;
}
.remove-image {
  position: absolute;
  right: -4px;
  top: -4px;
  background: transparent;
  color: white;
}
.remove-image :deep(svg) {
  padding: 4px;
  box-sizing: content-box;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.75);
}
.chat-input-actions {
  display: flex;
  align-items: center;
  padding-right: var(--spacing-xxs);
}
.doodle-badge {
  position: absolute;
  left: 4px;
  bottom: 4px;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 2px 5px;
  background: #171614eb;
  color: #ffdc58;
  font-size: 11px;
  line-height: 14px;
  white-space: nowrap;
  border-radius: 5px;
}
.attach-image:has(+ .attach-image) {
  margin-right: 0;
}
.attach-image {
  margin-right: auto;
  padding: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--color-text-tertiary);
  transition: color 120ms ease-out;
}
.attach-image:hover:not(:disabled),
.attach-image:focus-visible {
  color: var(--color-text-primary);
}
.attach-image:focus-visible {
  outline: 2px solid var(--color-accent-secondary);
  outline-offset: -5px;
}
@media (prefers-reduced-motion: no-preference) {
  .attach-image :deep(svg) {
    transition: transform 120ms ease-out;
  }
  .attach-image:active:not(:disabled) :deep(svg) {
    transform: scale(0.96);
  }
}
.attach-image:disabled,
.remove-image:disabled,
.retry-image:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.remove-image:active:not(:disabled),
.retry-image:active:not(:disabled) {
  transform: scale(0.96);
}
.image-error {
  color: var(--color-error);
  font-size: 12px;
  padding-bottom: 8px;
  overflow-wrap: anywhere;
}

.chat-textarea::placeholder {
  color: var(--color-text-secondary);
}
</style>

<template>
  <div class="chat-messages-container" ref="messagesContainer" @scroll.passive="onScroll">
    <AgentMessage :messages="[welcomeMessage]" />
    <template v-for="({ first, messages, interaction }, index) in messageGroups" :key="first.id">
      <UserMessage v-if="first.role === AgentMessageRole.USER" :message="first" />
      <AgentMessage
        v-else
        :messages="messages"
        :running="store.agentRunning && index === messageGroups.length - 1 && !interaction"
        @toggle-tools="nextTick(onScroll)"
      />
      <InteractionCard v-if="interaction" :record="interaction" />
    </template>
    <ThinkingIndicator
      v-if="indicatorStatus"
      :key="store.agentSessionId"
      :status="indicatorStatus"
      :reasoning="currentReasoning"
      :model-call-id="store.agentModelCall?.id"
      @toggle="scrollToBottom"
    />
    <div v-if="store.agentModelCall?.omittedImages" role="status">
      {{ t('aiPanel.imagesOmitted', { count: store.agentModelCall.omittedImages }) }}
    </div>
    <div v-if="failedMessage" class="chat-error" role="alert">
      {{ t(getAgentErrorKey(failedMessage.modelCallErrorCode ?? failedMessage.modelCallError)) }}
    </div>
    <div v-if="store.agentStorageError" class="chat-error" role="alert">
      {{ t(getAgentErrorKey(store.agentStorageError, 'aiPanel.errors.storageFailed')) }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, nextTick, watch, provide, computed, onBeforeUnmount, type DeepReadonly } from 'vue'
import MarkdownIt from 'markdown-it'
import UserMessage from './UserMessage.vue'
import AgentMessage from './AgentMessage.vue'
import ThinkingIndicator from './ThinkingIndicator.vue'
import InteractionCard from './InteractionCard.vue'
import { getAgentErrorKey } from './agentErrorMessage'
import { AgentMessageRole, MessagePartType, type DisplayMessage } from '@/core/agent/types'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'

const store = useUnifiedStore()
const { t } = useAppI18n()
type Message = DeepReadonly<DisplayMessage>

// 每次模型请求都会产生一条助手消息。用户发言和提问卡片之间的回复一起排版。
const messageGroups = computed(() => {
  const groups: { first: Message; messages: Message[]; interaction?: Message['interaction'] }[] = []
  for (const message of store.agentMessages) {
    const previous = groups.at(-1)
    if (
      message.role === AgentMessageRole.ASSISTANT &&
      previous?.first.role === AgentMessageRole.ASSISTANT &&
      !previous.interaction
    ) {
      previous.messages.push(message)
      previous.interaction = message.interaction
    } else {
      groups.push({ first: message, messages: [message], interaction: message.interaction })
    }
  }
  return groups
})

const indicatorStatus = ref<'thinking' | 'completed' | null>(null)
const currentReasoning = computed(
  () =>
    store.agentMessages.find((message) => message.id === store.agentModelCall?.assistantMessageId)
      ?.reasoning_content ?? '',
)

/** 失败原因随最后一条助手消息保存；新一轮对话后最后一条不再是失败消息，提示自动消失。 */
const failedMessage = computed(() => {
  const messages = store.agentMessages
  const last = messages[messages.length - 1]
  return last?.modelCallStatus === 'failed' ? last : null
})
let completedIndicatorTimer: ReturnType<typeof setTimeout> | null = null
const md = new MarkdownIt({ html: false, linkify: true, typographer: true })
provide('renderMarkdown', (content: string) => md.render(content))
const welcomeMessage = computed(() => ({
  id: 'welcome-1',
  role: AgentMessageRole.ASSISTANT,
  parts: [{ type: MessagePartType.TEXT as const, text: t('common.chat.welcomeMessage') }],
  created_at: new Date().toISOString(),
}))
const messagesContainer = ref<HTMLElement>()
let followMessages = true
function onScroll() {
  const element = messagesContainer.value
  if (element) followMessages = element.scrollHeight - element.scrollTop - element.clientHeight < 48
}
async function scrollToBottom() {
  if (!followMessages) return
  await nextTick()
  if (messagesContainer.value)
    messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight
}
function clearCompletedIndicatorTimer() {
  if (completedIndicatorTimer !== null) clearTimeout(completedIndicatorTimer)
  completedIndicatorTimer = null
}
watch(() => store.agentMessages, scrollToBottom, { deep: true })
watch(
  () => store.agentRunning,
  (sending) => {
    clearCompletedIndicatorTimer()
    indicatorStatus.value = sending
      ? 'thinking'
      : store.agentModelCall?.status === 'completed' && !store.agentPendingInteraction
        ? 'completed'
        : null
    void scrollToBottom()
    if (indicatorStatus.value === 'completed') {
      completedIndicatorTimer = setTimeout(() => {
        indicatorStatus.value = null
        completedIndicatorTimer = null
      }, 1200)
    }
  },
  { immediate: true },
)
onBeforeUnmount(clearCompletedIndicatorTimer)
void scrollToBottom()
</script>

<style scoped>
.chat-messages-container {
  flex: 1;
  overflow-y: auto;
  padding: var(--spacing-md);
  display: flex;
  flex-direction: column;
  gap: var(--spacing-sm);
}
.chat-error {
  color: var(--color-error);
}
.chat-messages-container::-webkit-scrollbar {
  width: 6px;
}
.chat-messages-container::-webkit-scrollbar-track {
  background: var(--color-bg-primary);
  border-radius: 3px;
}
.chat-messages-container::-webkit-scrollbar-thumb {
  background: var(--color-border-secondary);
  border-radius: 3px;
}
.chat-messages-container::-webkit-scrollbar-thumb:hover {
  background: var(--color-border-primary);
}
</style>

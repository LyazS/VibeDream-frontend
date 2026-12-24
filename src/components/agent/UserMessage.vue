<template>
  <div class="chat-message user">
    <div v-if="images.length" class="message-images">
      <template v-for="image in images" :key="image.attachmentId">
        <div v-if="image.type === MessagePartType.DOODLE" class="doodle-card">
          <AgentImage :attachment-id="image.attachmentId" :doodle="image" />
          <div v-for="note in image.annotations" :key="note.number" class="annotation">
            <strong>{{ note.number }}</strong
            >{{ note.text }}
          </div>
        </div>
        <AgentImage v-else :attachment-id="image.attachmentId" />
      </template>
    </div>
    <div v-if="textParts.length" class="message-bubble">
      <div v-for="(text, index) in textParts" :key="index" class="message-content">
        {{ text }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { AgentMessage, ImagePart, DoodlePart } from '@/core/agent/types'
import { MessagePartType } from '@/core/agent/types'
import { computed, type DeepReadonly } from 'vue'
import AgentImage from './AgentImage.vue'

const props = defineProps<{
  message: DeepReadonly<AgentMessage>
}>()

const images = computed(() =>
  props.message.parts.filter(
    (part): part is DeepReadonly<ImagePart | DoodlePart> =>
      (part.type === MessagePartType.IMAGE || part.type === MessagePartType.DOODLE) &&
      Boolean(part.attachmentId),
  ),
)
const textParts = computed(() =>
  props.message.parts.flatMap((part) =>
    part.type === MessagePartType.TEXT && part.text.trim() ? [part.text] : [],
  ),
)
</script>

<style scoped>
.chat-message {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  min-width: 0;
  margin-bottom: var(--spacing-sm);
}

.message-images {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  max-width: 100%;
}

.doodle-card {
  width: min(290px, 100%);
  overflow: hidden;
  border-radius: 12px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border-primary);
}
.doodle-card :deep(.agent-image) {
  width: 100%;
  aspect-ratio: auto;
  min-height: 80px;
  border-radius: 0;
}
.doodle-card :deep(.image-preview-trigger img) {
  display: block;
  height: auto;
}
.annotation {
  padding: 8px 12px;
  font-size: 13px;
  display: flex;
  gap: 8px;
  line-height: 20px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.annotation strong {
  min-width: 20px;
  height: 20px;
  color: #251e00;
  background: #ffdc58;
  text-align: center;
  border-radius: 10px;
}
.message-bubble {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 70%;
  padding: var(--spacing-sm) var(--spacing-md);
  border-radius: var(--border-radius-large);
  position: relative;
  word-wrap: break-word;
}

.chat-message.user .message-bubble {
  background-color: #3b82f6;
  color: white;
}

.message-content {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: var(--font-size-base);
  line-height: 1.4;
}
</style>

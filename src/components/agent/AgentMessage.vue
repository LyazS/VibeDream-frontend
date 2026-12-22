<template>
  <div v-for="block in blocks" :key="block.key" class="chat-message ai">
    <div class="message-bubble" :class="{ 'message-bubble--tools': block.kind === 'tools' }">
      <ToolCallGroup
        v-if="block.kind === 'tools'"
        :calls="block.calls"
        :running="running && block === blocks.at(-1)"
        @toggle="emit('toggleTools')"
      />
      <div
        v-else-if="block.kind === 'text'"
        class="markdown-body"
        v-html="renderMarkdown(block.text)"
      ></div>
      <div v-else class="message-status">
        {{
          t(block.status === 'cancelled' ? 'common.chat.replyCancelled' : 'common.chat.replyFailed')
        }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, type DeepReadonly } from 'vue'
import 'github-markdown-css/github-markdown.css'
import { MessagePartType, type DisplayMessage, type ToolCallView } from '@/core/agent/types'
import ToolCallGroup from './ToolCallGroup.vue'
import { useAppI18n } from '@/core/composables/useI18n'

const { t } = useAppI18n()

// 注入markdown渲染函数
const renderMarkdown = inject<(content: string) => string>('renderMarkdown', (content: string) => {
  return content
})

const props = defineProps<{
  messages: readonly DeepReadonly<DisplayMessage>[]
  running?: boolean
}>()
const emit = defineEmits<{ toggleTools: [] }>()

type Block =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'tools'; key: string; calls: DeepReadonly<ToolCallView>[] }
  | { kind: 'status'; key: string; status: 'cancelled' | 'failed' }

// 只以实际显示的内容分隔工具，空白正文和隐藏的推理内容不打断连续调用。
const blocks = computed(() => {
  const result: Block[] = []
  for (const message of props.messages) {
    for (const [index, part] of message.parts.entries()) {
      if (part.type === MessagePartType.TOOL_CALL) {
        const last = result.at(-1)
        if (last?.kind === 'tools') last.calls.push(part)
        else result.push({ kind: 'tools', key: `tools:${part.tool_call_id}`, calls: [part] })
      } else if (part.type === MessagePartType.TEXT && part.text.trim()) {
        result.push({ kind: 'text', key: `text:${message.id}:${index}`, text: part.text })
      }
    }
    const status = message.modelCallStatus
    if (status === 'cancelled' || status === 'failed') {
      result.push({ kind: 'status', key: `status:${message.id}`, status })
    }
  }
  return result
})
</script>

<style scoped>
.chat-message {
  display: flex;
}

.chat-message.ai {
  justify-content: flex-start;
  width: 100%;
}

.message-bubble {
  min-width: 0;
  max-width: 95%;
  padding: 0 var(--spacing-md);
  border-radius: var(--border-radius-large);
  position: relative;
  word-wrap: break-word;
  font-size: var(--font-size-base);
  line-height: 1.4;
}

.message-bubble--tools {
  width: 100%;
  max-width: none;
}

.markdown-body {
  color: var(--color-text-primary);
  background-color: transparent;

  /* github-markdown-css follows the OS color scheme by default. Keep rendered
     Markdown aligned with LightCut's dark editor theme instead. */
  --fgColor-default: var(--color-text-primary);
  --fgColor-muted: var(--color-text-secondary);
  --bgColor-default: var(--color-bg-secondary);
  --bgColor-muted: var(--color-bg-tertiary);
  --borderColor-default: var(--color-border-primary);
  --borderColor-muted: var(--color-border-secondary);
}

.message-status {
  color: var(--color-text-secondary);
  font-size: var(--font-size-base);
}

.markdown-body table {
  display: block;
  overflow-x: auto;
}

.markdown-body table tr {
  background-color: var(--color-bg-secondary);
}

.markdown-body table tr:nth-child(2n) {
  background-color: var(--color-bg-tertiary);
}
</style>

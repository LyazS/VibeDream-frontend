<template>
  <ol class="message-queue" aria-live="polite" :aria-label="t('aiPanel.queue.pending')">
    <li v-for="item in store.agentQueuedMessages" :key="item.id">
      <div class="queued-content">
        <span class="queued-mode">{{ t(`aiPanel.queue.${item.mode}`) }}</span>
        <span v-if="item.text" class="queued-text" :title="item.text">{{ item.text }}</span>
        <span v-if="item.images.length">
          {{ t('aiPanel.queue.images', { count: item.images.length }) }}
        </span>
      </div>
      <button type="button" @click="store.withdrawAgentQueued(item.id)">
        {{ t('aiPanel.queue.withdraw') }}
      </button>
    </li>
  </ol>
</template>

<script setup lang="ts">
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'

const store = useUnifiedStore()
const { t } = useAppI18n()
</script>

<style scoped>
.message-queue {
  max-height: min(24vh, 160px);
  overflow-y: auto;
  margin: 4px 16px;
  padding: 0;
  list-style: none;
  font-size: 12px;
  color: var(--color-text-secondary);
}
li,
.queued-content {
  display: flex;
  gap: 6px;
  align-items: center;
}
li {
  flex-wrap: wrap;
  gap: 2px 8px;
  padding: 4px 0;
}
li + li {
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}
.queued-content {
  flex: 1 1 132px;
  min-width: 0;
  white-space: nowrap;
}
.queued-mode {
  color: var(--color-accent-secondary);
}
.queued-text {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--color-text-primary);
}
button {
  margin-left: auto;
  border: 0;
  background: transparent;
  padding: 5px;
  border-radius: 4px;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
button:hover {
  color: var(--color-text-primary);
  background: rgba(255, 255, 255, 0.06);
}
button:focus-visible {
  outline: 2px solid var(--color-accent-secondary);
  outline-offset: -2px;
}
</style>

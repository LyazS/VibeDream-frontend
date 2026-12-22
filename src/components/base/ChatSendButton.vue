<template>
  <button
    type="button"
    class="chat-send-button"
    :disabled="disabled"
    :title="title"
    :aria-label="title"
    @click="emit('click', $event)"
  >
    <span class="chat-send-button__icon" aria-hidden="true">
      <component :is="icon" size="16px" />
    </span>
  </button>
</template>

<script setup lang="ts">
import type { Component } from 'vue'

defineProps<{
  disabled: boolean
  title: string
  icon: Component
}>()

const emit = defineEmits<{
  click: [event: MouseEvent]
}>()
</script>

<style scoped>
.chat-send-button {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 10px;
  background: transparent;
  cursor: pointer;
}

.chat-send-button:focus-visible {
  outline: 2px solid var(--color-accent-secondary);
  outline-offset: -4px;
}

.chat-send-button__icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background:
    linear-gradient(180deg, rgba(33, 150, 243, 0.22) 0%, rgba(33, 150, 243, 0.12) 100%),
    rgba(255, 255, 255, 0.03);
  color: #d9eeff;
  box-shadow:
    0 0 0 1px rgba(33, 150, 243, 0.16),
    0 2px 5px rgba(0, 0, 0, 0.12);
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast),
    box-shadow var(--transition-fast),
    transform var(--transition-fast);
}

.chat-send-button:hover:not(:disabled) .chat-send-button__icon {
  background:
    linear-gradient(180deg, rgba(33, 150, 243, 0.3) 0%, rgba(33, 150, 243, 0.16) 100%),
    rgba(255, 255, 255, 0.05);
  color: #fff;
  box-shadow:
    0 0 0 1px rgba(33, 150, 243, 0.24),
    0 3px 6px rgba(0, 0, 0, 0.16);
}

@media (prefers-reduced-motion: no-preference) {
  .chat-send-button:active:not(:disabled) .chat-send-button__icon {
    transform: scale(0.96);
  }
}

.chat-send-button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.chat-send-button :deep(svg) {
  margin-left: 1px;
}
</style>

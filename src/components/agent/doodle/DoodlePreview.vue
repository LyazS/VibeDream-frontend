<template>
  <dialog
    ref="dialog"
    class="doodle-preview"
    :aria-label="t('aiPanel.doodle.mode')"
    @keydown.stop
    @keyup.stop
    @cancel.prevent="emit('close')"
    @click.self="emit('close')"
  >
    <section>
      <header>
        <RiSketching size="18px" />
        {{ t('aiPanel.doodle.mode') }}
        <span>{{ framesToTimecodeCompact(data.frame) }}</span>
        <button type="button" autofocus :aria-label="t('common.close')" @click="emit('close')">
          <RiCloseLine />
        </button>
      </header>
      <div class="content">
        <div class="picture">
          <img :src="url" :alt="t('aiPanel.doodle.mode')" />
        </div>
        <ol v-if="data.annotations.length">
          <li v-for="note in data.annotations" :key="note.number" :value="note.number">
            <strong>{{ note.number }}</strong>
            <span>{{ note.text }}</span>
          </li>
        </ol>
      </div>
    </section>
  </dialog>
</template>

<script setup lang="ts">
import { onMounted, useTemplateRef } from 'vue'
import { RiCloseLine, RiSketching } from '@remixicon/vue'
import type { DoodleData } from '@/core/agent/types'
import { DOODLE_BACKGROUND } from '@/core/agent/constants/visual'
import { useAppI18n } from '@/core/composables/useI18n'
import { framesToTimecodeCompact } from '@/core/utils/timeUtils'
defineProps<{ url: string; data: DoodleData }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useAppI18n()
const dialog = useTemplateRef('dialog')
onMounted(() => dialog.value?.showModal())
</script>

<style scoped>
dialog {
  margin: auto;
  padding: 0;
  border: 0;
  background: transparent;
  max-width: 96vw;
  max-height: 94vh;
  color: #eee;
}
dialog::backdrop {
  background: #08090dde;
}
section {
  background: #202024;
  border-radius: 14px;
  overflow: hidden;
}
header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px 6px 16px;
  font-size: 14px;
}
header svg {
  color: #ffdc58;
}
header span {
  color: #bcbcc5;
  font: 12px monospace;
}
header button {
  color: inherit;
  background: none;
  border: 0;
  border-radius: 8px;
  cursor: pointer;
  margin-left: auto;
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
}
header button:hover {
  background: #ffffff0e;
}
header button svg {
  color: inherit;
  width: 20px;
}
.content {
  display: flex;
  max-height: 80vh;
}
.picture {
  background: v-bind(DOODLE_BACKGROUND);
  display: grid;
  place-items: center;
  min-width: 0;
}
img {
  display: block;
  min-width: 0;
  max-width: 100%;
  max-height: 80vh;
}
ol {
  list-style: none;
  padding: 8px;
  margin: 0;
  flex: 0 0 min(260px, 26vw);
  overflow: auto;
}
li {
  display: flex;
  gap: 10px;
  padding: 10px;
  font: 13px/1.55 system-ui;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  text-align: left;
}
strong {
  flex: none;
  min-width: 20px;
  height: 20px;
  text-align: center;
  border-radius: 20px;
  background: #ffdc58;
  color: #241c06;
}
@media (max-width: 700px) {
  .content {
    flex-direction: column;
  }
  img {
    max-height: 55vh;
  }
  ol {
    flex: auto;
    max-height: 25vh;
  }
}
</style>

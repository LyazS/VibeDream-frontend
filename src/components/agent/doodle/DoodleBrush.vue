<template>
  <div
    class="brush"
    :style="{ color: brush.color }"
    @pointerenter="enter"
    @pointerleave="leave"
    @pointerdown.stop
    @wheel.stop.prevent
    @focusout="focusOut"
  >
    <button
      class="brush-trigger"
      :aria-label="t('aiPanel.doodle.brush')"
      :aria-expanded="open"
      @click="open = $event.detail > 0 || !open"
    >
      <RiSketching size="18px" />
    </button>
    <Transition name="palette">
      <div v-if="open" class="brush-menu" :class="{ above }">
        <div class="palette">
          <div class="colors" role="group" :aria-label="t('aiPanel.doodle.color')">
            <button
              v-for="(color, name) in colors"
              :key="name"
              :aria-label="t('aiPanel.doodle.colors.' + name)"
              :aria-pressed="color === brush.color"
              :style="{ color }"
              @click="brush = { ...brush, color }"
            >
              <span><RiCheckLine v-if="color === brush.color" size="15px" /></span>
            </button>
          </div>
          <div class="widths" role="group" :aria-label="t('aiPanel.doodle.width')">
            <button
              v-for="width in widths"
              :key="width"
              :aria-label="width + ' px'"
              :aria-pressed="width === brush.width"
              @click="brush = { ...brush, width }"
            >
              <span :style="{ height: width + 'px' }" />
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount } from 'vue'
import { RiCheckLine, RiSketching } from '@remixicon/vue'
import { useAppI18n } from '@/core/composables/useI18n'
import type { Brush } from '@/core/agent/doodle/ink'
import { colors, widths } from './useBrush'

defineProps<{ above: boolean }>()
const brush = defineModel<Brush>({ required: true })
const open = defineModel<boolean>('open', { required: true })
const { t } = useAppI18n()
let timer: number
function enter(event: PointerEvent) {
  clearTimeout(timer)
  if (!event.buttons && event.pointerType !== 'touch') open.value = true
}
function leave(event: PointerEvent) {
  const root = event.currentTarget as HTMLElement
  if (event.pointerType === 'touch' || root.contains(document.activeElement)) return
  // 斜向移至另一侧的色块时，指针可能会短暂经过相邻工具。
  timer = window.setTimeout(() => (open.value = false), 160)
}
function focusOut(event: FocusEvent) {
  const root = event.currentTarget as HTMLElement
  if (!root.contains(event.relatedTarget as Node | null)) open.value = false
}
onBeforeUnmount(() => clearTimeout(timer))
</script>

<style scoped>
.brush {
  display: flex;
}
button {
  display: grid;
  place-items: center;
  height: 40px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid #96c8ff;
  outline-offset: -2px;
}
button:active {
  scale: 0.96;
}
.brush-trigger {
  width: 40px;
  position: relative;
}
.brush-trigger::after {
  position: absolute;
  content: '';
  right: 0;
  width: 1px;
  height: 18px;
  background: #ffffff26;
}
.brush-trigger[aria-expanded='true']::before,
.widths button::before {
  content: '';
  position: absolute;
  inset: 4px;
  border-radius: 8px;
  background: #ffffff12;
}
.brush-menu {
  position: absolute;
  inset: 100% 0 auto;
  padding-top: 8px;
  z-index: 1;
}
.brush-menu.above {
  inset: auto 0 100%;
  padding: 0 0 8px;
}
.palette {
  background: #262629;
  padding: 6px;
  border-radius: 12px;
  box-shadow:
    0 0 0 1px #ffffff29,
    0 3px 6px #0003,
    0 9px 24px #0006;
}
.colors,
.widths {
  display: flex;
}
.palette button {
  flex: 1;
  min-width: 0;
  position: relative;
}
.colors span {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: currentColor;
}
.colors svg {
  color: #19191c;
}
.colors [aria-pressed='true'] span {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
.colors button:hover span {
  scale: 1.1;
}
.widths {
  border-top: 1px solid #ffffff1f;
  margin-top: 4px;
  padding-top: 4px;
}
.widths button::before {
  background: transparent;
}
.widths button:hover::before {
  background: #ffffff0d;
}
.widths [aria-pressed='true']::before {
  background: #ffffff1a;
  box-shadow: inset 0 0 0 1px #ffffff38;
}
.widths span {
  width: 58%;
  border-radius: 12px;
  background: currentColor;
}
.palette-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .colors span,
  button {
    transition: scale 120ms ease-out;
  }
  .palette-enter-active,
  .palette-leave-active {
    transition:
      opacity 120ms ease-out,
      transform 120ms ease-out;
  }
  .palette-enter-from,
  .palette-leave-to {
    opacity: 0;
    transform: translateY(-4px);
  }
  .above.palette-enter-from,
  .above.palette-leave-to {
    transform: translateY(4px);
  }
}
</style>

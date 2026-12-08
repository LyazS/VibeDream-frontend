<template>
  <div class="property-item effect-slot-field">
    <label :title="definition.description">{{ label }}</label>

    <div
      class="effect-slot-dropzone"
      :class="dropzoneClass"
      @dragover.prevent="handleDragOver"
      @dragleave="handleDragLeave"
      @drop.prevent="handleDrop"
    >
      <template v-if="sourceItem">
        <div class="effect-slot-thumb">
          <MediaItemThumbnail
            v-if="sourceItem.mediaItemId"
            :media-id="sourceItem.mediaItemId"
            compact
          />
        </div>
        <div class="effect-slot-meta">
          <span class="effect-slot-name" :title="sourceName">{{ sourceName }}</span>
          <span class="effect-slot-detail">{{ sourceDetail }}</span>
          <span v-if="sourceOutOfRange" class="effect-slot-warning">
            {{ t('properties.customEffect.slot.outOfRange') }}
          </span>
        </div>
        <button type="button" class="effect-slot-action" @click="clearSlot">
          {{ t('properties.customEffect.slot.clear') }}
        </button>
      </template>

      <template v-else-if="slotValue">
        <div class="effect-slot-meta">
          <span class="effect-slot-name is-invalid">
            {{ t('properties.customEffect.slot.missingSource') }}
          </span>
          <span class="effect-slot-detail">{{ slotValue }}</span>
        </div>
        <button type="button" class="effect-slot-action" @click="clearSlot">
          {{ t('properties.customEffect.slot.clear') }}
        </button>
      </template>

      <template v-else>
        <span class="effect-slot-hint">{{ t('properties.customEffect.slot.dropHint') }}</span>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import MediaItemThumbnail from '@/components/panels/MediaItemThumbnail.vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'
import { framesToTimecodeCompact } from '@/core/utils/timeUtils'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import { DropTargetType } from '@/core/types/drag'
import type { EffectParamSlotDropTargetInfo } from '@/core/types/drag'
import type {
  CustomEffectParamDefinition,
  CustomEffectParamValue,
} from '@/core/custom-effects/types'

interface Props {
  /** 效果项 id；槽位值写入该效果项的 effectParams。 */
  itemId: string
  paramKey: string
  definition: CustomEffectParamDefinition
  modelValue: CustomEffectParamValue | undefined
}

const props = defineProps<Props>()

const emit = defineEmits<{
  (e: 'commit', value: CustomEffectParamValue): void
}>()

const unifiedStore = useUnifiedStore()
const { t } = useAppI18n()

const label = computed(() => props.definition.label?.trim() || props.paramKey)
const slotValue = computed(() =>
  typeof props.modelValue === 'string' ? props.modelValue.trim() : '',
)

/** 失效绑定（片段被删除或不是视频/图片）保持引用原样，渲染时降级为透明黑。 */
const sourceItem = computed(() =>
  slotValue.value ? unifiedStore.getTimelineItem(slotValue.value) : undefined,
)
const sourceIsVisual = computed(() => {
  const item = sourceItem.value
  if (!item) return false
  return (
    TimelineItemQueries.isVideoTimelineItem(item) || TimelineItemQueries.isImageTimelineItem(item)
  )
})

const sourceName = computed(() => {
  const item = sourceItem.value
  if (!item) return ''
  return unifiedStore.getMediaItem(item.mediaItemId)?.name ?? item.mediaItemId
})

const sourceDetail = computed(() => {
  const item = sourceItem.value
  if (!item) return ''
  const trackName = unifiedStore.getTrack(item.trackId)?.name ?? item.trackId
  const start = framesToTimecodeCompact(item.timeRange.timelineStartTime)
  const end = framesToTimecodeCompact(item.timeRange.timelineEndTime)
  return `${trackName} · ${start} - ${end}`
})

/** 播放头不在源片段范围只做提示，不影响绑定。 */
const sourceOutOfRange = computed(() => {
  const item = sourceItem.value
  if (!item || !sourceIsVisual.value) return false
  const frame = unifiedStore.currentFrame
  return frame < item.timeRange.timelineStartTime || frame >= item.timeRange.timelineEndTime
})

const dragState = ref<'idle' | 'accept' | 'reject'>('idle')
const dropzoneClass = computed(() => ({
  'is-accept': dragState.value === 'accept',
  'is-reject': dragState.value === 'reject',
  'is-invalid': slotValue.value !== '' && !sourceIsVisual.value,
}))

function resetDragState(): void {
  dragState.value = 'idle'
}

watch(
  () => props.itemId,
  () => {
    resetDragState()
  },
)

/**
 * 拖拽可能在槽位之外结束（Esc 取消、拖到画布外），这时不会触发 dragleave，
 * 用全局事件兜底复位高亮，避免边框一直停在 accept/reject 状态。
 */
onMounted(() => {
  window.addEventListener('dragend', resetDragState)
  window.addEventListener('drop', resetDragState)
})

onBeforeUnmount(() => {
  window.removeEventListener('dragend', resetDragState)
  window.removeEventListener('drop', resetDragState)
})

function targetInfo(): EffectParamSlotDropTargetInfo {
  return {
    targetType: DropTargetType.EFFECT_PARAM_SLOT,
    targetId: props.itemId,
    paramKey: props.paramKey,
  }
}

function handleDragOver(event: DragEvent): void {
  if (!event.dataTransfer?.types.includes('application/x-unified-drag')) {
    resetDragState()
    return
  }
  dragState.value = unifiedStore.handleDragOver(event, targetInfo()) ? 'accept' : 'reject'
}

function handleDragLeave(): void {
  resetDragState()
}

async function handleDrop(event: DragEvent): Promise<void> {
  resetDragState()
  const result = await unifiedStore.handleDrop(event, targetInfo())
  if (!result.success && result.error) {
    unifiedStore.messageWarning(result.error)
  }
}

function clearSlot(): void {
  emit('commit', '')
}
</script>

<style scoped>
.effect-slot-field {
  flex-direction: column;
  align-items: stretch;
  gap: var(--spacing-xs);
}

.effect-slot-dropzone {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
  min-height: 54px;
  padding: var(--spacing-xs) var(--spacing-sm);
  border: 1px dashed var(--color-border-primary);
  border-radius: var(--border-radius-small);
  background: var(--color-bg-secondary);
  transition: border-color 0.15s ease;
}

.effect-slot-dropzone.is-accept {
  border-color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 10%, transparent);
}

.effect-slot-dropzone.is-reject {
  border-color: var(--color-status-error);
  background: color-mix(in srgb, var(--color-status-error) 10%, transparent);
}

.effect-slot-dropzone.is-invalid {
  border-color: var(--color-status-error);
}

.effect-slot-thumb {
  flex: none;
  width: 56px;
  height: 32px;
  overflow: hidden;
  border-radius: var(--border-radius-small);
  background: var(--color-bg-primary);
}

.effect-slot-meta {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.effect-slot-name {
  overflow: hidden;
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.effect-slot-name.is-invalid {
  color: var(--color-status-error);
}

.effect-slot-detail {
  overflow: hidden;
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.effect-slot-warning {
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  opacity: 0.8;
}

.effect-slot-hint {
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
}

.effect-slot-action {
  flex: none;
  padding: 2px 8px;
  border: 1px solid var(--color-border-primary);
  border-radius: var(--border-radius-small);
  background: transparent;
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  cursor: pointer;
}

.effect-slot-action:hover {
  color: var(--color-text-primary);
  border-color: var(--color-primary);
}
</style>

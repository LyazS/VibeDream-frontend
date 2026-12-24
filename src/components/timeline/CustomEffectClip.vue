<template>
  <div
    class="unified-timeline-clip"
    :class="clipClasses"
    :style="clipStyle"
    data-media-type="effect"
    :data-timeline-item-id="item.id"
    :data-timeline-status="item.timelineStatus"
    :title="item.timelineStatus === 'error' ? item.runtime.error : name"
    draggable="true"
    @click.stop="handleSelect"
    @dragstart="handleDragStart"
    @dragend="handleDragEnd"
    @contextmenu.stop.prevent="emit('contextmenu', item.id, $event)"
  >
    <div
      v-if="canResize"
      class="resize-handle resize-handle-left"
      draggable="false"
      @mousedown.stop="handleResizeStart('left', $event)"
    ></div>

    <div v-if="name" class="clip-name-overlay">{{ name }}</div>
    <div class="clip-content"></div>

    <div
      v-if="canResize"
      class="resize-handle resize-handle-right"
      draggable="false"
      @mousedown.stop="handleResizeStart('right', $event)"
    ></div>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { getClipHorizontalStyle } from './clipLayout'
import { useUnifiedStore } from '@/core/unifiedStore'
import { useAppI18n } from '@/core/composables/useI18n'
import { DEFAULT_TRACK_PADDING } from '@/constants/TrackConstants'
import type { UnifiedTrackData } from '@/core/track/TrackTypes'
import type {
  CustomEffectTimeRange,
  CustomEffectTimelineItemData,
} from '@/core/custom-effects/types'
import type { SnapResultState } from '@/core/composables/useTimelineSnap'
import { DragSourceType, type TimelineItemDragParams } from '@/core/types/drag'
import { buildClipSelectionId } from '@/core/types/timelineSelection'

const props = defineProps<{
  item: CustomEffectTimelineItemData
  track: UnifiedTrackData
  timelineWidth: number
  selected: boolean
  isMultiSelected: boolean
}>()

const emit = defineEmits<{
  select: [itemId: string, event: MouseEvent]
  contextmenu: [itemId: string, event: MouseEvent]
  resize: [itemId: string, range: CustomEffectTimeRange]
  updateSnapResult: [snapResult: SnapResultState | null]
}>()

const unifiedStore = useUnifiedStore()
const { t } = useAppI18n()

const dragging = ref(false)
const resizing = ref<'left' | 'right' | null>(null)
const previewStart = ref(0)
const previewEnd = ref(0)

let pointerStartX = 0
let pointerStartFrame = 0
let pointerStartEndFrame = 0

const name = computed(
  () =>
    unifiedStore.getDirectory(props.item.effectDirectoryId)?.name ?? props.item.effectDirectoryId,
)

/** 调整区间只依赖 timeRange，不依赖效果包是否已编译完成。 */
const canResize = computed(() => props.selected && !props.isMultiSelected)

const clipClasses = computed(() => ({
  'media-type-effect': true,
  [`status-${props.item.timelineStatus}`]: true,
  selected: props.selected,
  dragging: dragging.value,
  resizing: Boolean(resizing.value),
  'track-hidden': !props.track.isVisible,
}))

const clipStyle = computed(() => {
  const start = resizing.value ? previewStart.value : props.item.timeRange.timelineStartTime
  const end = resizing.value ? previewEnd.value : props.item.timeRange.timelineEndTime
  const left = unifiedStore.frameToPixel(start, props.timelineWidth)
  const right = unifiedStore.frameToPixel(end, props.timelineWidth)

  return {
    ...getClipHorizontalStyle(left, right, props.timelineWidth),
    height: `${Math.max(20, props.track.height - DEFAULT_TRACK_PADDING * 2)}px`,
    top: `${DEFAULT_TRACK_PADDING}px`,
  }
})

function handleSelect(event: MouseEvent): void {
  emit('select', props.item.id, event)
}

function handleDragStart(event: DragEvent): void {
  if (event.ctrlKey || resizing.value) {
    event.preventDefault()
    return
  }

  if (props.isMultiSelected || unifiedStore.selectedTimelineSelectionIds.size > 1) {
    unifiedStore.messageWarning(t('timeline.clip.multiSelectDragWarning'))
    event.preventDefault()
    return
  }

  unifiedStore.pause()

  const selectionId = buildClipSelectionId(props.item.id)
  if (!unifiedStore.isTimelineSelectionSelected(selectionId)) {
    unifiedStore.selectTimelineSelection(selectionId)
  }

  const sourceHandler = unifiedStore.getSourceHandler(DragSourceType.TIMELINE_ITEM)
  if (!sourceHandler) {
    console.error('未找到 TimelineItemSourceHandler')
    event.preventDefault()
    return
  }

  const params: TimelineItemDragParams = { timelineItemId: props.item.id }
  const element = event.currentTarget as HTMLElement
  try {
    const dragData = sourceHandler.createDragData(element, event, params)
    unifiedStore.startDrag(event, dragData)
    dragging.value = true
  } catch (error) {
    console.error('创建效果项拖拽数据失败:', error)
    event.preventDefault()
  }
}

function handleDragEnd(): void {
  dragging.value = false
  unifiedStore.endDrag()
}

function beginResizeSession(event: MouseEvent): void {
  pointerStartX = event.clientX
  pointerStartFrame = props.item.timeRange.timelineStartTime
  pointerStartEndFrame = props.item.timeRange.timelineEndTime
  previewStart.value = pointerStartFrame
  previewEnd.value = pointerStartEndFrame
}

function handleResizeStart(side: 'left' | 'right', event: MouseEvent): void {
  if (event.button !== 0) return
  event.preventDefault()
  unifiedStore.pause()
  beginResizeSession(event)
  resizing.value = side
  if (unifiedStore.snapConfig.enabled) {
    unifiedStore.startSnapDrag([props.item.id])
  }
  document.addEventListener('mousemove', handleResizeMove)
  document.addEventListener('mouseup', handleResizeUp, { once: true })
}

function handleResizeMove(event: MouseEvent): void {
  if (!resizing.value) return
  const deltaX = event.clientX - pointerStartX

  if (resizing.value === 'left') {
    const startPixel = unifiedStore.frameToPixel(pointerStartFrame, props.timelineWidth)
    const requested = Math.round(
      unifiedStore.pixelToFrame(startPixel + deltaX, props.timelineWidth),
    )
    previewStart.value = Math.max(0, Math.min(applySnap(requested), previewEnd.value - 1))
    return
  }

  const endPixel = unifiedStore.frameToPixel(pointerStartEndFrame, props.timelineWidth)
  const requested = Math.round(unifiedStore.pixelToFrame(endPixel + deltaX, props.timelineWidth))
  previewEnd.value = Math.max(previewStart.value + 1, applySnap(requested))
}

function handleResizeUp(): void {
  document.removeEventListener('mousemove', handleResizeMove)
  if (resizing.value) {
    emit('resize', props.item.id, {
      timelineStartTime: previewStart.value,
      timelineEndTime: previewEnd.value,
    })
  }
  cleanupSnap()
  resizing.value = null
}

function applySnap(frame: number): number {
  if (!unifiedStore.snapConfig.enabled) {
    emit('updateSnapResult', null)
    return frame
  }

  const snapResult = unifiedStore.calculateSnapPosition(frame, {
    excludeClipIds: [props.item.id],
    customThreshold: unifiedStore.snapConfig.threshold,
  })
  if (!snapResult) {
    emit('updateSnapResult', null)
    return frame
  }

  emit('updateSnapResult', {
    snapped: true,
    frame: snapResult.frame,
    snapPoint: snapResult.snapPoint,
    distance: snapResult.distance,
  })
  return snapResult.frame
}

function cleanupSnap(): void {
  if (unifiedStore.snapConfig.enabled) {
    unifiedStore.endSnapDrag()
  }
  emit('updateSnapResult', null)
}

onUnmounted(() => {
  document.removeEventListener('mousemove', handleResizeMove)
  document.removeEventListener('mouseup', handleResizeUp)
  if (resizing.value) cleanupSnap()
})
</script>

<style scoped>
.unified-timeline-clip.media-type-effect .clip-content {
  border-radius: var(--clip-border-radius);
}

.unified-timeline-clip.media-type-effect.selected .clip-content {
  background: linear-gradient(135deg, var(--color-clip-selected), var(--color-clip-selected-dark));
}
</style>

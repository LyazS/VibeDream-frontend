import { ref, computed, type Ref } from 'vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import { TRACK_CONTROL_WIDTH } from '@/constants/LayoutConstants'
import { getTimelineDivisions } from '@/core/utils/timelineDivisions'
import type { SnapPoint } from '@/types/snap'
import { useTimelineWheelHandler, TimelineWheelSource } from './useTimelineWheelHandler'

/**
 * 时间轴时间刻度模块
 * 提供时间轴时间刻度相关的功能，包括刻度标记计算、事件处理等
 */
export function useTimelineTimeScale(scaleContainer: Ref<HTMLElement | undefined>) {
  const unifiedStore = useUnifiedStore()

  // 拖拽状态
  const isDragging = ref(false)

  // 当前吸附结果
  const currentSnapResult = ref<{
    snapped: boolean
    frame: number
    snapPoint?: SnapPoint
    distance?: number
  } | null>(null)

  const divisions = computed(() =>
    getTimelineDivisions({
      width: unifiedStore.TimelineContentWidth,
      totalDurationFrames: unifiedStore.totalDurationFrames,
      zoomLevel: unifiedStore.zoomLevel,
      scrollOffset: unifiedStore.scrollOffset,
      maxVisibleDurationFrames: unifiedStore.maxVisibleDurationFrames,
    }),
  )

  function updateContainerWidth() {
    if (scaleContainer.value) {
      unifiedStore.setContainerWidth(scaleContainer.value.clientWidth + TRACK_CONTROL_WIDTH)
    }
  }

  /**
   * 计算点击位置对应的帧数
   * 注意：时间刻度区域的宽度应该使用 timelineWidth（不包含轨道控制区域）
   */
  function calculateFrameFromClick(event: MouseEvent): number {
    if (!scaleContainer.value) return 0

    const rect = scaleContainer.value.getBoundingClientRect()
    const clickX = event.clientX - rect.left
    return unifiedStore.pixelToFrame(clickX, unifiedStore.TimelineContentWidth)
  }

  /**
   * 计算全局鼠标位置对应的帧数
   * 注意：时间刻度区域的宽度应该使用 timelineWidth（不包含轨道控制区域）
   */
  function calculateFrameFromGlobalMouse(event: MouseEvent): number {
    if (!scaleContainer.value) return 0

    const rect = scaleContainer.value.getBoundingClientRect()
    // 限制鼠标X坐标在刻度容器范围内
    const clampedX = Math.max(rect.left, Math.min(event.clientX, rect.right))
    const clickX = clampedX - rect.left
    return unifiedStore.pixelToFrame(clickX, unifiedStore.TimelineContentWidth)
  }

  /**
   * 处理时间刻度区域的点击事件
   */
  function handleTimeScaleClick(event: MouseEvent) {
    const frame = calculateFrameFromClick(event)
    unifiedStore.seekToFrame(Math.round(frame))
  }

  /**
   * 处理时间刻度区域的鼠标按下事件
   */
  function handleTimeScaleMouseDown(event: MouseEvent) {
    // 阻止默认行为，防止文本选择
    event.preventDefault()

    unifiedStore.pause()

    // 开始拖拽，设置拖拽状态
    isDragging.value = true
    const frame = calculateFrameFromClick(event)
    unifiedStore.seekToFrame(Math.round(frame))

    // 添加全局鼠标事件监听器，处理拖拽到区域外的情况
    document.addEventListener('mousemove', handleGlobalMouseMove)
    document.addEventListener('mouseup', handleGlobalMouseUp)
  }

  /**
   * 处理全局鼠标移动事件
   */
  function handleGlobalMouseMove(event: MouseEvent) {
    if (isDragging.value) {
      let frame = calculateFrameFromGlobalMouse(event)

      // 应用吸附功能到时间刻度拖拽
      if (unifiedStore.snapConfig.enabled && unifiedStore.snapConfig.playhead) {
        // 开始拖拽阶段，收集候选目标
        if (!unifiedStore.isSnapCalculating) {
          unifiedStore.startSnapDrag([])
        }

        // 计算吸附位置
        const snapOptions = {
          excludeClipIds: [],
          customThreshold: unifiedStore.snapConfig.threshold,
        }
        const calculatedSnapResult = unifiedStore.calculateSnapPosition(frame, snapOptions)
        if (calculatedSnapResult) {
          // 避免吸附到播放头自身位置
          const isSnappingToCurrentPlayhead = calculatedSnapResult.snapPoint?.type === 'playhead'
          if (!isSnappingToCurrentPlayhead) {
            frame = calculatedSnapResult.frame
          }
        }
      }

      unifiedStore.seekToFrame(Math.round(frame))
    }
  }

  /**
   * 处理全局鼠标释放事件
   */
  function handleGlobalMouseUp() {
    // 结束拖拽
    isDragging.value = false

    // 移除全局事件监听器
    document.removeEventListener('mousemove', handleGlobalMouseMove)
    document.removeEventListener('mouseup', handleGlobalMouseUp)

    // 清理吸附状态
    if (unifiedStore.snapConfig.enabled && unifiedStore.snapConfig.playhead) {
      unifiedStore.endSnapDrag()
    }

    // 清理吸附结果
    currentSnapResult.value = null
  }

  /**
   * 处理时间刻度区域的鼠标移动事件
   */
  function handleTimeScaleMouseMove(event: MouseEvent) {
    if (isDragging.value) {
      let frame = calculateFrameFromClick(event)

      // 应用吸附功能到时间刻度拖拽
      if (unifiedStore.snapConfig.enabled && unifiedStore.snapConfig.playhead) {
        // 计算吸附位置
        const snapOptions = {
          excludeClipIds: [],
          customThreshold: unifiedStore.snapConfig.threshold,
        }
        const calculatedSnapResult = unifiedStore.calculateSnapPosition(frame, snapOptions)
        if (calculatedSnapResult) {
          // 避免吸附到播放头自身位置
          const isSnappingToCurrentPlayhead = calculatedSnapResult.snapPoint?.type === 'playhead'
          if (!isSnappingToCurrentPlayhead) {
            frame = calculatedSnapResult.frame
          }
        }
      }

      unifiedStore.seekToFrame(Math.round(frame))
    }
  }

  /**
   * 处理时间刻度区域的鼠标释放事件
   */
  function handleTimeScaleMouseUp() {
    handleGlobalMouseUp()
  }

  // 使用统一的滚轮处理
  const { handleWheel: handleTimeScaleWheel } = useTimelineWheelHandler(scaleContainer, {
    source: TimelineWheelSource.TIME_SCALE, // 时间刻度区域
  })

  return {
    // 状态
    isDragging,
    currentSnapResult,

    // 计算属性
    divisions,

    // 方法
    updateContainerWidth,
    calculateFrameFromClick,
    handleTimeScaleClick,
    handleTimeScaleMouseDown,
    handleTimeScaleMouseMove,
    handleTimeScaleMouseUp,
    handleTimeScaleWheel,
  }
}

import { computed, type Ref } from 'vue'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import type { BlendMode } from '@/core/timelineitem/model/blendMode'
import { isBlendMode } from '@/core/timelineitem/model/blendMode'
import type { ClipPropertyChange } from '@/core/property-system'
import {
  audioVolumeSchema,
  visualBlendIntensitySchema,
  visualPositionSchema,
  visualRotationSchema,
  visualSizeSchema,
  type PropertySchema,
} from '@/core/property-system/fields'
import { historyLabels } from '@/core/modules/historyLabel'
import {
  clearAudioVolumeOverlay,
  clearVisualBlendIntensityOverlay,
  clearVisualPositionOverlay,
  clearVisualRotationOverlay,
  clearVisualSizeOverlay,
  getAudioVolumeOverlay,
  getVisualBlendIntensityOverlay,
  getVisualPositionOverlay,
  getVisualSizeOverlay,
  setAudioVolumeOverlay,
  setVisualBlendIntensityOverlay,
  setVisualPositionOverlay,
  setVisualRotationOverlay,
  setVisualSizeOverlay,
} from '@/core/property-system/render-state'

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function useTransformControls(selectedTimelineItem: Ref<UnifiedTimelineItemData | null>) {
  const unifiedStore = useUnifiedStore()

  function commit(
    item: UnifiedTimelineItemData,
    patch: Pick<ClipPropertyChange, 'visual' | 'audio'>,
  ) {
    return unifiedStore.updateClipPropertiesWithHistory({
      timelineItemId: item.id,
      historyLabel: historyLabels.updateProperties(),
      ...patch,
    })
  }

  function commitField(item: UnifiedTimelineItemData, schema: PropertySchema, value: unknown) {
    return commit(item, { [schema.target]: schema.normalize(value) })
  }

  const visualRenderConfig = computed(() => {
    const item = selectedTimelineItem.value
    if (!item || !TimelineItemQueries.hasVisualProperties(item)) {
      return null
    }
    return TimelineItemQueries.getResolvedRenderConfig(item).visual
  })
  const audioRenderConfig = computed(() => {
    const item = selectedTimelineItem.value
    if (!item || !TimelineItemQueries.hasAudioProperties(item)) {
      return null
    }
    return TimelineItemQueries.getResolvedRenderConfig(item).audio
  })

  function getOriginalDimensions() {
    const item = selectedTimelineItem.value
    if (!item || !TimelineItemQueries.hasVisualProperties(item)) {
      return { width: 0, height: 0 }
    }

    const mediaItem = unifiedStore.getMediaItem(item.mediaItemId)
    const currentRenderConfig = visualRenderConfig.value
    return {
      width: mediaItem?.runtime.bunny?.originalWidth ?? currentRenderConfig?.width ?? 0,
      height: mediaItem?.runtime.bunny?.originalHeight ?? currentRenderConfig?.height ?? 0,
    }
  }

  const visualX = computed(() => visualRenderConfig.value?.x ?? 0)
  const visualY = computed(() => visualRenderConfig.value?.y ?? 0)
  const displayWidth = computed(() => visualRenderConfig.value?.width ?? 0)
  const displayHeight = computed(() => visualRenderConfig.value?.height ?? 0)
  const rotation = computed(() => visualRenderConfig.value?.rotation ?? 0)
  const blendIntensity = computed(() => visualRenderConfig.value?.blendIntensity ?? 1)
  const blendMode = computed(() => visualRenderConfig.value?.blendMode ?? 'normal')
  const volume = computed(() => audioRenderConfig.value?.volume ?? 1)
  const elementWidth = computed(() => getOriginalDimensions().width)
  const elementHeight = computed(() => getOriginalDimensions().height)
  const proportionalScale = computed(() =>
    Boolean(
      selectedTimelineItem.value &&
        TimelineItemQueries.hasVisualProperties(selectedTimelineItem.value) &&
        visualRenderConfig.value?.proportionalScale,
    ),
  )
  function getScaledSizeFromWidth(nextWidth: number): Record<string, number> {
    const { width: originalWidth, height: originalHeight } = getOriginalDimensions()
    if (originalWidth <= 0 || originalHeight <= 0) {
      return { width: nextWidth }
    }

    return {
      width: nextWidth,
      height: Math.round((nextWidth * originalHeight) / originalWidth),
    }
  }

  function getScaledSizeFromHeight(nextHeight: number): Record<string, number> {
    const { width: originalWidth, height: originalHeight } = getOriginalDimensions()
    if (originalWidth <= 0 || originalHeight <= 0) {
      return { height: nextHeight }
    }

    return {
      width: Math.round((nextHeight * originalWidth) / originalHeight),
      height: nextHeight,
    }
  }

  async function commitRotationDeferredUpdate(nextValue?: number) {
    const item = selectedTimelineItem.value
    if (!item) return
    const nextRotation = typeof nextValue === 'number' ? nextValue : rotation.value
    await commitField(item, visualRotationSchema, nextRotation)
    clearVisualRotationOverlay(item)
  }

  async function commitPositionDeferredUpdate(axis: 'x' | 'y', nextValue?: number) {
    const item = selectedTimelineItem.value
    if (!item) return

    const positionOverlay = getVisualPositionOverlay(item)
    const currentRenderConfig = visualRenderConfig.value
    const resolvedValue =
      typeof nextValue === 'number'
        ? nextValue
        : (positionOverlay?.[axis] ?? currentRenderConfig?.[axis])

    if (!isFiniteNumber(resolvedValue)) {
      return
    }

    await commitField(item, visualPositionSchema, {
      [axis]: resolvedValue,
    })
    clearVisualPositionOverlay(item)
  }

  async function commitVisualPositionDeferredUpdate() {
    const item = selectedTimelineItem.value
    if (!item) return

    const positionOverlay = getVisualPositionOverlay(item)
    if (!positionOverlay) return

    const currentRenderConfig = visualRenderConfig.value
    const x = positionOverlay.x ?? currentRenderConfig?.x
    const y = positionOverlay.y ?? currentRenderConfig?.y
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) return

    await commitField(item, visualPositionSchema, {
      x,
      y,
    })
    clearVisualPositionOverlay(item)
  }

  async function commitSizeDeferredUpdate(axis: 'width' | 'height', nextValue?: number) {
    const item = selectedTimelineItem.value
    if (!item) return

    const sizeOverlay = getVisualSizeOverlay(item)
    const currentRenderConfig = visualRenderConfig.value
    const resolvedValue =
      typeof nextValue === 'number'
        ? nextValue
        : (sizeOverlay?.[axis] ?? currentRenderConfig?.[axis])

    if (!isFiniteNumber(resolvedValue)) {
      return
    }

    const patch =
      axis === 'width'
        ? proportionalScale.value
          ? getScaledSizeFromWidth(resolvedValue)
          : { width: resolvedValue }
        : proportionalScale.value
          ? getScaledSizeFromHeight(resolvedValue)
          : { height: resolvedValue }

    await commitField(item, visualSizeSchema, patch)
    clearVisualSizeOverlay(item)
  }

  async function commitBlendIntensityDeferredUpdate(nextValue?: number) {
    const item = selectedTimelineItem.value
    if (!item) return

    const blendIntensityOverlay = getVisualBlendIntensityOverlay(item)
    const currentRenderConfig = visualRenderConfig.value
    const nextBlendIntensity =
      typeof nextValue === 'number'
        ? nextValue
        : (blendIntensityOverlay?.blendIntensity ?? currentRenderConfig?.blendIntensity)

    if (!isFiniteNumber(nextBlendIntensity)) return

    await commitField(item, visualBlendIntensitySchema, nextBlendIntensity)
    clearVisualBlendIntensityOverlay(item)
  }

  async function commitVolumeDeferredUpdate(nextValue?: number) {
    const item = selectedTimelineItem.value
    if (!item) return

    const volumeOverlay = getAudioVolumeOverlay(item)
    const currentRenderConfig = audioRenderConfig.value
    const nextVolume =
      typeof nextValue === 'number'
        ? nextValue
        : (volumeOverlay?.volume ?? currentRenderConfig?.volume)

    if (!isFiniteNumber(nextVolume)) return

    await commitField(item, audioVolumeSchema, nextVolume)
    clearAudioVolumeOverlay(item)
  }

  async function commitVisualGeometryDeferredUpdate() {
    const item = selectedTimelineItem.value
    if (!item) return

    const sizeOverlay = getVisualSizeOverlay(item)
    const positionOverlay = getVisualPositionOverlay(item)
    if (!sizeOverlay && !positionOverlay) return

    const currentRenderConfig = visualRenderConfig.value
    if (!currentRenderConfig) return
    const { width, height, x, y } = currentRenderConfig
    await commit(item, {
      visual: {
        ...(sizeOverlay && visualSizeSchema.normalize({ width, height })),
        ...(positionOverlay && visualPositionSchema.normalize({ x, y })),
      },
    })
    clearVisualSizeOverlay(item)
    clearVisualPositionOverlay(item)
  }

  async function setPositionPatchDirectly(value: Record<string, number>) {
    const item = selectedTimelineItem.value
    if (!item) return
    await commitField(item, visualPositionSchema, value)
  }

  const setVisualPositionDeferred = (x: number, y: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    setVisualPositionOverlay(item, { x, y })
  }

  const setVisualXDeferred = (x: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    setVisualPositionOverlay(item, { x })
  }

  const setVisualYDeferred = (y: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    setVisualPositionOverlay(item, { y })
  }

  const setVisualSizeDeferred = (width: number, height: number, x?: number, y?: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    setVisualSizeOverlay(item, { width, height })
    if (typeof x === 'number' || typeof y === 'number') {
      const positionPatch: Record<string, number> = {}
      if (typeof x === 'number') positionPatch.x = x
      if (typeof y === 'number') positionPatch.y = y
      setVisualPositionOverlay(item, positionPatch)
    }
  }

  const setVisualRotationDeferred = (nextRotation: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    setVisualRotationOverlay(item, nextRotation)
  }

  const commitVisualXDeferredUpdate = async (x: number) => {
    await commitPositionDeferredUpdate('x', x)
  }

  const commitVisualYDeferredUpdate = async (y: number) => {
    await commitPositionDeferredUpdate('y', y)
  }

  const setWidthDeferred = (width: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    if (proportionalScale.value) {
      setVisualSizeOverlay(item, getScaledSizeFromWidth(width))
      return
    }
    setVisualSizeOverlay(item, { width })
  }

  const setHeightDeferred = (height: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    if (proportionalScale.value) {
      setVisualSizeOverlay(item, getScaledSizeFromHeight(height))
      return
    }
    setVisualSizeOverlay(item, { height })
  }

  const commitWidthDeferredUpdate = async (width: number) => {
    await commitSizeDeferredUpdate('width', width)
  }

  const commitHeightDeferredUpdate = async (height: number) => {
    await commitSizeDeferredUpdate('height', height)
  }

  const setBlendIntensityDeferred = (nextBlendIntensity: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    setVisualBlendIntensityOverlay(item, nextBlendIntensity)
  }

  const updateVolumeDeferred = (nextVolume: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    setAudioVolumeOverlay(item, nextVolume)
  }

  const setSizeDirectly = async (width: number, height: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    await commitField(item, visualSizeSchema, {
      width,
      height,
    })
  }

  const applyScalePreset = async (mode: 'fit' | 'fill') => {
    if (elementWidth.value <= 0 || elementHeight.value <= 0) return

    const canvasWidth = unifiedStore.videoResolution.width
    const canvasHeight = unifiedStore.videoResolution.height
    const scale =
      mode === 'fit'
        ? Math.min(canvasWidth / elementWidth.value, canvasHeight / elementHeight.value)
        : Math.max(canvasWidth / elementWidth.value, canvasHeight / elementHeight.value)

    await setSizeDirectly(
      Math.round(elementWidth.value * scale),
      Math.round(elementHeight.value * scale),
    )
  }

  const fitToCanvas = async () => {
    await applyScalePreset('fit')
  }

  const fillCanvas = async () => {
    await applyScalePreset('fill')
  }

  const setRotationDirectly = async (nextRotation: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    clearVisualRotationOverlay(item)
    await commitField(item, visualRotationSchema, nextRotation)
  }

  const setBlendIntensityDirectly = async (nextBlendIntensity: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    await commitField(item, visualBlendIntensitySchema, nextBlendIntensity)
  }

  const setBlendModeDirectly = async (nextBlendMode: BlendMode) => {
    const item = selectedTimelineItem.value
    if (!item || !TimelineItemQueries.hasVisualProperties(item)) return
    if (!isBlendMode(nextBlendMode)) return

    await commit(item, { visual: { blendMode: nextBlendMode } })
  }

  const setVolume = async (nextVolume: number) => {
    const item = selectedTimelineItem.value
    if (!item) return
    await commitField(item, audioVolumeSchema, nextVolume)
  }

  const setMutedDirectly = async (nextMuted: boolean) => {
    const item = selectedTimelineItem.value
    if (!item || !TimelineItemQueries.hasAudioProperties(item)) return

    await commit(item, { audio: { isMuted: nextMuted } })
  }

  const toggleProportionalScale = async () => {
    const item = selectedTimelineItem.value
    if (!item || !TimelineItemQueries.hasVisualProperties(item)) return

    const proportionalScale = !item.baseRenderConfig.visual.proportionalScale
    const size = proportionalScale ? getScaledSizeFromWidth(displayWidth.value) : undefined
    await commit(item, {
      visual: {
        proportionalScale,
        ...(size?.height !== undefined && visualSizeSchema.normalize(size)),
      },
    })
  }

  const alignHorizontal = async (mode: 'left' | 'center' | 'right') => {
    const item = selectedTimelineItem.value
    const currentRenderConfig = visualRenderConfig.value
    if (!item || !currentRenderConfig) return

    const canvasWidth = unifiedStore.videoResolution.width
    const itemWidth = (currentRenderConfig.width ?? 0) * (item.runtime.motion?.scale ?? 1)
    const targetX =
      mode === 'left'
        ? -canvasWidth / 2 + itemWidth / 2
        : mode === 'right'
          ? canvasWidth / 2 - itemWidth / 2
          : 0

    await setPositionPatchDirectly({ x: targetX - (item.runtime.motion?.origin?.x ?? 0) })
  }

  const alignVertical = async (mode: 'top' | 'middle' | 'bottom') => {
    const item = selectedTimelineItem.value
    const currentRenderConfig = visualRenderConfig.value
    if (!item || !currentRenderConfig) return

    const canvasHeight = unifiedStore.videoResolution.height
    const itemHeight = (currentRenderConfig.height ?? 0) * (item.runtime.motion?.scale ?? 1)
    const targetY =
      mode === 'top'
        ? canvasHeight / 2 - itemHeight / 2
        : mode === 'bottom'
          ? -canvasHeight / 2 + itemHeight / 2
          : 0

    await setPositionPatchDirectly({ y: targetY - (item.runtime.motion?.origin?.y ?? 0) })
  }

  return {
    visualX,
    visualY,
    displayWidth,
    displayHeight,
    rotation,
    blendIntensity,
    blendMode,
    volume,
    proportionalScale,
    setVisualPositionDeferred,
    setVisualXDeferred,
    setVisualYDeferred,
    setVisualSizeDeferred,
    setVisualRotationDeferred,
    setWidthDeferred,
    setHeightDeferred,
    setBlendIntensityDeferred,
    updateVolumeDeferred,
    commitVisualXDeferredUpdate,
    commitVisualYDeferredUpdate,
    commitWidthDeferredUpdate,
    commitHeightDeferredUpdate,
    commitVisualPositionDeferredUpdate,
    commitVisualGeometryDeferredUpdate,
    commitRotationDeferredUpdate,
    commitBlendIntensityDeferredUpdate,
    commitVolumeDeferredUpdate,
    fitToCanvas,
    fillCanvas,
    setRotationDirectly,
    setBlendIntensityDirectly,
    setBlendModeDirectly,
    setVolume,
    setMutedDirectly,
    toggleProportionalScale,
    alignHorizontal,
    alignVertical,
  }
}

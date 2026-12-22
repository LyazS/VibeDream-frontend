import { computed } from 'vue'
import { expect, it } from 'vitest'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { cloneTimelineItem } from '@/core/timelineitem/runtime/factory'
import { getResolvedRenderConfig } from '@/core/timelineitem/queries/render'
import {
  clearAudioVolumeOverlay,
  clearVisualBlendIntensityOverlay,
  clearVisualPositionOverlay,
  clearVisualRotationOverlay,
  clearVisualSizeOverlay,
  getAudioVolumeOverlay,
  getVisualBlendIntensityOverlay,
  getVisualPositionOverlay,
  getVisualRotationOverlay,
  getVisualSizeOverlay,
  setAudioVolumeOverlay,
  setVisualBlendIntensityOverlay,
  setVisualPositionOverlay,
  setVisualRotationOverlay,
  setVisualSizeOverlay,
} from '@/core/property-system/render-state'

function video() {
  return cloneTimelineItem({
    id: 'clip',
    mediaType: 'video',
    timeRange: { timelineStartTime: 0, timelineEndTime: 60, clipStartTime: 0, clipEndTime: 60 },
    baseRenderConfig: {
      visual: {
        x: 100,
        y: 50,
        width: 320,
        height: 240,
        rotation: 45,
        blendIntensity: 0.8,
        blendMode: 'normal',
        proportionalScale: true,
      },
      audio: { volume: 0.7, isMuted: false },
    },
    runtime: { isInitialized: true },
  } as UnifiedTimelineItemData<'video'>)
}

it('isolates live edits from same-ID copies made before and during editing without tracking', () => {
  const original = video()
  const before = cloneTimelineItem(original)
  setVisualPositionOverlay(original, { x: 0 })
  setVisualSizeOverlay(original, { height: 99 })
  setVisualRotationOverlay(original, 0)
  setVisualBlendIntensityOverlay(original, -1)
  setAudioVolumeOverlay(original, 2)
  const during = cloneTimelineItem(original)

  expect(getResolvedRenderConfig(original)).toMatchObject({
    visual: { x: 0, y: 50, width: 320, height: 99, rotation: 0, blendIntensity: 0 },
    audio: { volume: 1, isMuted: false },
  })
  for (const copy of [before, during]) {
    expect(copy.id).toBe(original.id)
    expect(copy.runtime.overlay).toBeUndefined()
    expect(copy.runtime.motion).toBeUndefined()
    expect(getResolvedRenderConfig(copy)).toEqual(original.baseRenderConfig)
  }
  setVisualPositionOverlay(during, { x: 25 })
  clearVisualPositionOverlay(original)
  expect(getResolvedRenderConfig(during).visual.x).toBe(25)
  expect(getResolvedRenderConfig(original).visual.x).toBe(100)
})

it('composes partial reactive edits over static properties and clears only the committed group', () => {
  const item = video()
  item.baseRenderConfig = {
    visual: { ...item.baseRenderConfig.visual, x: 7, y: 9, width: 200 },
    audio: { volume: 0.5, isMuted: true },
  }
  const resolved = computed(() => getResolvedRenderConfig(item))
  expect(resolved.value).toBe(item.baseRenderConfig)
  setVisualPositionOverlay(item, { x: 1 })
  expect(resolved.value.visual).toMatchObject({ x: 1, y: 9 })
  setVisualPositionOverlay(item, { y: 2 })
  setVisualSizeOverlay(item, { width: 30 })
  setVisualSizeOverlay(item, { height: 40 })
  setVisualRotationOverlay(item, 0)
  setVisualBlendIntensityOverlay(item, 0)
  setAudioVolumeOverlay(item, 0)
  expect(getVisualPositionOverlay(item)).toEqual({ x: 1, y: 2 })
  expect(getVisualSizeOverlay(item)).toEqual({ width: 30, height: 40 })
  expect(getVisualRotationOverlay(item)).toEqual({ rotation: 0 })
  expect(getVisualBlendIntensityOverlay(item)).toEqual({ blendIntensity: 0 })
  expect(getAudioVolumeOverlay(item)).toEqual({ volume: 0 })
  expect(resolved.value.audio).toEqual({ volume: 0, isMuted: true })

  clearVisualSizeOverlay(item)
  expect(getVisualSizeOverlay(item)).toBeUndefined()
  expect(resolved.value.visual).toMatchObject({ width: 200, height: 240, x: 1, y: 2 })
  clearVisualPositionOverlay(item)
  expect(getVisualPositionOverlay(item)).toBeUndefined()
  expect(resolved.value.visual).toMatchObject({ x: 7, y: 9, rotation: 0, blendIntensity: 0 })
  clearVisualRotationOverlay(item)
  clearVisualBlendIntensityOverlay(item)
  expect(item.runtime.overlay).toEqual({ audio: { volume: 0 } })
  clearAudioVolumeOverlay(item)
  expect(item.runtime.overlay).toBeUndefined()
  expect(resolved.value).toBe(item.baseRenderConfig)
  expect(resolved.value.audio.volume).toBe(0.5)
  expect(item.baseRenderConfig.visual).toMatchObject({ x: 7, y: 9, rotation: 45 })
})

it('isolates volume edits on audio-only clones', () => {
  const audio = cloneTimelineItem({
    id: 'music',
    mediaType: 'audio',
    timeRange: video().timeRange,
    baseRenderConfig: { audio: { volume: 0.8, isMuted: false } },
    runtime: { isInitialized: true },
  } as UnifiedTimelineItemData<'audio'>)
  setAudioVolumeOverlay(audio, 0.1)
  const copy = cloneTimelineItem(audio)
  expect(getResolvedRenderConfig(audio).audio.volume).toBe(0.1)
  expect(getResolvedRenderConfig(copy)).toEqual({ audio: { volume: 0.8, isMuted: false } })
  clearAudioVolumeOverlay(audio)
  expect(audio.runtime.overlay).toBeUndefined()
})

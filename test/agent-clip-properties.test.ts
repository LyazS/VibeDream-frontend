import { describe, expect, it, vi } from 'vitest'
import { reactive, shallowRef } from 'vue'
import { ClipPropertyEditService } from '@/core/property-system/ClipPropertyEditService'
import { readClipGroup } from '@/core/property-system/clipSnapshot'
import { useTransformControls } from '@/core/composables/useTransformControls'
import { UpdateClipPropertiesCommand } from '@/core/modules/commands/UpdateClipPropertiesCommand'
import type { ClipPropertyChange } from '@/core/property-system'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import { getResolvedRenderConfig } from '@/core/timelineitem/queries/render'

const store = vi.hoisted(() => ({
  getTimelineItem: vi.fn(),
  getMediaItem: vi.fn(),
  updateClipPropertiesWithHistory: vi.fn(),
}))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => store }))

function setup() {
  const clip = reactive<UnifiedTimelineItemData<'video'>>({
    id: 'clip',
    itemKind: 'media',
    mediaItemId: 'video',
    mediaType: 'video',
    timelineStatus: 'ready',
    trackId: 'track',
    timeRange: { timelineStartTime: 90, timelineEndTime: 150, clipStartTime: 0, clipEndTime: 60 },
    baseRenderConfig: {
      visual: {
        x: 10,
        y: -5.123,
        width: 320,
        height: 180,
        rotation: 0,
        blendIntensity: 1,
        blendMode: 'normal',
        proportionalScale: true,
      },
      audio: { volume: 1, isMuted: false },
    },
    runtime: { isInitialized: true },
  })
  const history: UpdateClipPropertiesCommand[] = []
  store.getTimelineItem.mockImplementation((id: string) => (id === clip.id ? clip : undefined))
  store.updateClipPropertiesWithHistory.mockImplementation(async (change: ClipPropertyChange) => {
    const command = new UpdateClipPropertiesCommand(change, store)
    await command.execute()
    history.push(command)
  })
  return {
    clip,
    history,
    controls: useTransformControls(shallowRef(clip)),
    service: new ClipPropertyEditService(),
  }
}

describe('static clip properties', () => {
  it('keeps canvas geometry previews local and commits size and position in one undo step', async () => {
    const { clip, history, controls } = setup()
    controls.setVisualSizeDeferred(640, 360, 30, 20)
    const resized = { width: 640, height: 360, x: 30, y: 20 }
    expect(getResolvedRenderConfig(clip).visual).toMatchObject(resized)
    expect(readClipGroup(clip, 'visual')).toMatchObject({
      position: { x: 10, y: -5.12 },
      size: { width: 320, height: 180 },
    })
    await controls.commitVisualGeometryDeferredUpdate()
    expect(clip.runtime.overlay).toBeUndefined()
    expect(clip.baseRenderConfig.visual).toMatchObject(resized)
    expect(history).toHaveLength(1)
    await history[0]!.undo()
    expect(clip.baseRenderConfig.visual).toMatchObject({
      x: 10,
      y: -5.123,
      width: 320,
      height: 180,
    })
    await history[0]!.execute()
    expect(clip.baseRenderConfig.visual).toMatchObject(resized)
  })

  it('applies visual and audio edits together without rounding the untouched axis', async () => {
    const { clip, history, service } = setup()
    const request = {
      item: clip,
      match: { 'visual.position.x': 10, 'visual.size.width': 320, 'audio.volume': 1 },
      apply: { 'visual.position.x': 30, 'visual.size.width': 640, 'audio.volume': 0.25 },
    }
    await service.updateClipProperties(request)
    expect(clip.baseRenderConfig.visual).toMatchObject({
      x: 30,
      y: -5.123,
      width: 640,
      height: 360,
    })
    expect(clip.baseRenderConfig.audio.volume).toBe(0.25)
    await expect(
      service.updateClipProperties({
        ...request,
        match: { ...request.match, 'visual.position.x': 30, 'visual.size.width': 640 },
        apply: { ...request.apply, 'visual.position.x': 40 },
      }),
    ).rejects.toMatchObject({ toolCode: 'match_failed' })
    expect(clip.baseRenderConfig.visual.x).toBe(30)
    expect(history).toHaveLength(1)
    await history[0]!.undo()
    expect(clip.baseRenderConfig.visual).toMatchObject({ x: 10, width: 320, height: 180 })
    expect(clip.baseRenderConfig.audio.volume).toBe(1)
  })

  it('rejects an invalid proportional size before saving any fields', async () => {
    const { clip, history, service } = setup()
    await expect(
      service.updateClipProperties({
        item: clip,
        match: { 'visual.size.width': 320, 'audio.volume': 1 },
        apply: { 'visual.size.width': 0.001, 'audio.volume': 0.3 },
      }),
    ).rejects.toMatchObject({ toolCode: 'invalid_value_type' })
    expect(clip.baseRenderConfig.visual).toMatchObject({ width: 320, height: 180 })
    expect(clip.baseRenderConfig.audio.volume).toBe(1)
    expect(history).toHaveLength(0)
  })

  it('uses the same limits for preview and commit while leaving other fields intact', async () => {
    const { controls, clip } = setup()
    controls.updateVolumeDeferred(-0.2)
    controls.setBlendIntensityDeferred(0.4)
    expect(controls.volume.value).toBe(0)
    await controls.commitVolumeDeferredUpdate()
    expect(clip.baseRenderConfig.audio.volume).toBe(0)
    expect(clip.runtime.overlay).toEqual({ visual: { blendIntensity: 0.4 } })
    await controls.commitBlendIntensityDeferredUpdate()
    expect(clip.baseRenderConfig.visual.blendIntensity).toBe(0.4)
    expect(clip.runtime.overlay).toBeUndefined()
    await controls.setMutedDirectly(true)
    expect(clip.baseRenderConfig.audio).toEqual({ volume: 0, isMuted: true })
    await expect(controls.setRotationDirectly(NaN)).rejects.toThrow('finite')
  })
})

it('matches displayed values exactly, skips unchanged storage and undoes sub-cent changes', async () => {
  const { clip, history, service } = setup()
  const write = (path: string, old: number, value: number) =>
    service.updateClipProperties({
      item: clip,
      match: { [path]: old },
      apply: { [path]: value },
    })
  await write('audio.volume', 1, 1)
  await write('visual.size.width', 320, 320)
  await write('visual.position.y', -5.12, -5.123)
  expect(history).toHaveLength(0)
  await expect(write('audio.volume', 0.995, 0.6)).rejects.toMatchObject({
    toolCode: 'match_failed',
  })
  await write('visual.position.y', -5.12, -5.12)
  expect(clip.baseRenderConfig.visual.y).toBe(-5.12)
  expect(history).toHaveLength(1)
  await history[0]!.undo()
  expect(clip.baseRenderConfig.visual.y).toBe(-5.123)
})

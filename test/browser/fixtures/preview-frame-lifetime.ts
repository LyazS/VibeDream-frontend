import { VideoSample } from 'mediabunny'
import { parseCustomEffectConfig } from '@/core/custom-effects/config'
import { customEffectPackageRepository } from '@/core/custom-effects/packageRepository'
import {
  createCustomEffectPresetFiles,
  getCustomEffectPreset,
} from '@/core/custom-effects/templates'
import { createCustomEffectTimelineItem } from '@/core/custom-effects/timelineItem'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { VisualFrame } from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { TimelineWebGLRenderer } from '@/core/webgl2/renderer/TimelineWebGLRenderer'

function createClip(id: string, x: number): UnifiedTimelineItemData<'video'> {
  return {
    id,
    itemKind: 'media',
    mediaType: 'video',
    trackId: id,
    mediaItemId: id,
    timelineStatus: 'ready',
    timeRange: { timelineStartTime: 0, timelineEndTime: 2, clipStartTime: 0, clipEndTime: 2 },
    baseRenderConfig: {
      visual: {
        x,
        y: 0,
        width: 16,
        height: 16,
        rotation: 0,
        blendMode: 'normal',
        blendIntensity: 1,
        proportionalScale: true,
      },
      audio: { volume: 1, isMuted: false },
    },
    runtime: { isInitialized: true },
  }
}

function createSample(rgba: number[]): VideoSample {
  const pixels = new Uint8Array(16 * 16 * 4)
  for (let i = 0; i < pixels.length; i += 4) pixels.set(rgba, i)

  return new VideoSample(pixels, { format: 'RGBA', codedWidth: 16, codedHeight: 16, timestamp: 0 })
}

export async function renderBorrowedPreviewFrames(withEffect: boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = 32
  canvas.height = 16
  const trackIndexMap = new Map([
    ['left', 0],
    ['effect', 1],
    ['right', 2],
  ])
  const renderer = new TimelineWebGLRenderer({
    canvas,
    getTrack: () => ({ isVisible: true }),
    getMediaItem: () => undefined,
    trackIndexMap: () => trackIndexMap,
  })
  // 效果槽位仍可采样放在画布外的片段，右侧普通片段则在效果完成后叠加。
  const left = createClip('left', withEffect ? -48 : -8)
  const right = createClip('right', 8)
  const clips = [left, right]
  const samples = [createSample([255, 0, 0, 255]), createSample([0, 0, 255, 255])]
  const frames = new Map<string, VisualFrame>(
    clips.map((clip, i) => [
      clip.id,
      { frameNumber: 0, timeRange: clip.timeRange, videoSample: samples[i], clockwiseRotation: 0 },
    ]),
  )
  const effect = createCustomEffectTimelineItem({
    effectDirectoryId: 'test-transition',
    trackId: 'effect',
    startFrame: 0,
    durationFrames: 2,
    effectParams: { from: left.id },
  })
  const readPackage = customEffectPackageRepository.readPackage
  if (withEffect) {
    const preset = getCustomEffectPreset('crossfade-transition')
    if (!preset) throw new Error('Missing transition preset')
    const files = createCustomEffectPresetFiles(preset)
    const config = parseCustomEffectConfig(files['config.json'])
    customEffectPackageRepository.readPackage = async (directoryId) => ({
      directoryId,
      files,
      config,
    })
  }

  try {
    // 模拟解码器在渲染器第一次异步等待时替换并关闭缓存样本。
    queueMicrotask(() => samples.forEach((sample) => sample.close()))
    await renderer.render(clips, 0, frames, withEffect ? [effect] : [])
    const gl = canvas.getContext('webgl2')!
    const pixel = new Uint8Array(4)
    const readPixel = (x: number) => {
      gl.readPixels(x, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      return Array.from(pixel)
    }
    return { left: readPixel(8), right: readPixel(24), effectError: effect.runtime.error }
  } finally {
    customEffectPackageRepository.readPackage = readPackage
    renderer.dispose()
  }
}

export async function removeDuringPreviewCompile() {
  const canvas = document.createElement('canvas')
  const renderer = new TimelineWebGLRenderer({
    canvas,
    getTrack: () => ({ isVisible: true }),
    getMediaItem: () => undefined,
    trackIndexMap: () => new Map([['effect', 0]]),
  })
  const item = createCustomEffectTimelineItem({
    effectDirectoryId: 'pending',
    trackId: 'effect',
    startFrame: 0,
    durationFrames: 2,
  })
  const readPackage = customEffectPackageRepository.readPackage
  const gate = Promise.withResolvers<void>()
  let reads = 0
  customEffectPackageRepository.readPackage = async () => {
    reads++
    await gate.promise
    throw Error('removed')
  }
  try {
    const frame = renderer.render([], 0, new Map(), [item])
    renderer.disposeCustomEffectItem(item.id)
    gate.resolve()
    const presented = await frame
    return { reads, presented, error: item.runtime.error }
  } finally {
    gate.resolve()
    customEffectPackageRepository.readPackage = readPackage
    renderer.dispose()
  }
}

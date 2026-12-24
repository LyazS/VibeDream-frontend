import { loadProjectTimeline } from '@/core/utils/projectFileOperations'
import { CustomEffectRegistry } from '@/core/custom-effects/CustomEffectRegistry'
import type { CustomEffectTiming } from '@/core/custom-effects/types'
// 仅由测试开发服务器加载，应用入口不会导入或注册这些方法。
import { unifiedProjectManager } from '@/core/managers/project/UnifiedProjectManager'
import { useUnifiedStore } from '@/core/unifiedStore'
import router from '@/router'
import { createMediaFileImportService } from '@/core/media-import/MediaFileImportService'
import { customEffectPackageRepository } from '@/core/custom-effects/packageRepository'
import { CustomEffectCompilationError } from '@/core/custom-effects/compilationError'
import { exportProjectWithCancel } from '@/core/utils/projectExporter'
import { QUALITY_MEDIUM } from 'mediabunny'

export async function createEffectProject(): Promise<string> {
  // 保持 16:9，在软件 WebGL 下避免高分辨率预览阻塞拖动和逐帧断言。
  const project = await unifiedProjectManager.createProject('Custom effect UI smoke', {
    settings: {
      videoResolution: { name: '360p', width: 640, height: 360, aspectRatio: '16:9' },
      timelineDurationFrames: 1800,
    },
  })
  await router.push(`/editor/${project.id}`)
  return project.id
}

export function projectReady(): boolean {
  const store = useUnifiedStore()
  return store.isProjectSettingsReady && store.isProjectTimelineReady
}

export async function createSelectedEffectItem(
  presetId = 'parameter-demo',
  effectName = 'Smoke Effect',
  startFrame = 0,
): Promise<{
  itemId: string
  trackId: string
  directoryId: string
}> {
  const store = useUnifiedStore()
  const currentDirId = store.currentDir?.id
  if (!currentDirId) throw new Error('No current library directory')

  await store.addTrackWithHistory('effect')
  const effectTrack = store.tracks.find((track) => track.type === 'effect')
  if (!effectTrack) throw new Error('Effect track was not created')

  const created = await store.createCustomEffect(effectName, currentDirId, presetId)
  if (!created.success) throw new Error(created.error)

  const item = await store.createCustomEffectItem(created.directoryId, effectTrack.id, startFrame)
  return { itemId: item.id, trackId: effectTrack.id, directoryId: created.directoryId }
}

export function selectedEffectState(): {
  selectedId: string | null
  effectName: string | null
  effectStatus: string | null
} {
  const store = useUnifiedStore()
  const selectedId = store.selectedClipTimelineItemId
  const effect = selectedId ? store.getCustomEffectItem(selectedId) : undefined
  return {
    selectedId: selectedId ?? null,
    effectName: effect
      ? (store.getDirectory(effect.effectDirectoryId)?.name ?? effect.effectDirectoryId)
      : null,
    effectStatus: effect?.timelineStatus ?? null,
  }
}
export async function addSecondEffectTrack(): Promise<string> {
  const store = useUnifiedStore()
  const existingTrackIds = new Set(store.tracks.map((track) => track.id))
  await store.addTrackWithHistory('effect')
  const created = store.tracks.find(
    (track) => track.type === 'effect' && !existingTrackIds.has(track.id),
  )
  if (!created) throw new Error('Second effect track was not created')
  return created.id
}

export function getEffectItemTrackId(itemId: string): string | null {
  return useUnifiedStore().getCustomEffectItem(itemId)?.trackId ?? null
}

export async function addTrack(type: 'video' | 'audio' | 'effect'): Promise<string> {
  const store = useUnifiedStore()
  const existingTrackIds = new Set(store.tracks.map((track) => track.id))
  await store.addTrackWithHistory(type)
  const created = store.tracks.find(
    (track) => track.type === type && !existingTrackIds.has(track.id),
  )
  if (!created) throw new Error(`Track was not created: ${type}`)
  return created.id
}

export async function tryMoveEffectItem(itemId: string, trackId: string): Promise<string | null> {
  try {
    await useUnifiedStore().moveCustomEffectItem(itemId, 0, trackId)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export async function createEffectItem(
  directoryId: string,
  trackId: string,
  startFrame: number,
): Promise<string> {
  const item = await useUnifiedStore().createCustomEffectItem(directoryId, trackId, startFrame)
  return item.id
}

export async function autoArrangeEffectTrack(trackId: string): Promise<void> {
  await useUnifiedStore().autoArrangeTrackWithHistory(trackId)
}

export function effectItemRange(itemId: string): { start: number; end: number } | null {
  const item = useUnifiedStore().getCustomEffectItem(itemId)
  return item
    ? { start: item.timeRange.timelineStartTime, end: item.timeRange.timelineEndTime }
    : null
}

export async function undo(): Promise<void> {
  await useUnifiedStore().undo()
}

export async function changeOriginalEffect(itemId: string) {
  const store = useUnifiedStore()
  const item = store.getCustomEffectItem(itemId)!
  await store.setCustomEffectParams(item.id, { ...item.effectParams, angle: 45 })
  const range = { timelineStartTime: 30, timelineEndTime: 60 }
  await store.resizeCustomEffectItem(item.id, range)
  // 同一区间第二次提交不应产生历史记录。
  await store.resizeCustomEffectItem(item.id, range)
}

export async function redo(): Promise<void> {
  await useUnifiedStore().redo()
}

export async function saveAndReadEffectRange(itemId: string) {
  const store = useUnifiedStore()
  if (!(await store.manualSave())) throw new Error('Save failed')
  const timeline = await loadProjectTimeline(store.projectId)
  return timeline?.customEffectItems.find((item) => item.id === itemId)?.timeRange
}

export function effectItemStatus(itemId: string) {
  const item = useUnifiedStore().getCustomEffectItem(itemId)
  return item && { status: item.timelineStatus, error: item.runtime.error }
}

export function setEffectTimelineStatus(
  itemId: string,
  status: 'ready' | 'loading' | 'error',
): void {
  const item = useUnifiedStore().getCustomEffectItem(itemId)
  if (!item) throw new Error(`Effect item not found: ${itemId}`)
  item.timelineStatus = status
}

export function effectParamValue(itemId: string, key: string): unknown {
  return useUnifiedStore().getCustomEffectItem(itemId)?.effectParams?.[key]
}

const TEST_IMAGE_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAGElEQVR42gXBgQEAAATAoPjc5VMiaUeXPENwB37ljBtyAAAAAElFTkSuQmCC'

export async function importImageIntoEffectPackage(directoryId: string): Promise<{
  mediaId: string
  mediaType: string
  packageBytes: number
}> {
  const store = useUnifiedStore()
  const configItem = store
    .getDirectoryContent(directoryId)
    .find((item) => item.type === 'asset' && store.getAsset(item.id)?.name === 'config.json')
  if (!configItem) throw new Error('config.json not found')
  const configAsset = store.getAsset(configItem.id)
  if (!configAsset || configAsset.family !== 'text') {
    throw new Error('config.json is not a text asset')
  }

  const configContent = await store.ensureTextContent(configAsset.id)
  if (!configContent.success) throw new Error(configContent.error)
  const config = JSON.parse(configContent.content) as { files: string[] }

  const binary = atob(TEST_IMAGE_BASE64)
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  const file = new File([bytes as BlobPart], 'colors.png', { type: 'image/png' })
  const media = await createMediaFileImportService(store).importFile(file, directoryId, {
    waitUntilReady: true,
  })

  config.files = [...config.files, 'colors.png']
  const saved = await store.saveTextContent(configAsset.id, JSON.stringify(config, null, 2))
  if (!saved.success) throw new Error(saved.error)

  const effectPackage = await customEffectPackageRepository.readPackage(directoryId)
  const image = effectPackage.files['colors.png']
  if (!(image instanceof Uint8Array)) throw new Error('package image is not binary')

  return { mediaId: media.id, mediaType: media.mediaType, packageBytes: image.length }
}

export async function saveEffectTextFile(
  directoryId: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const store = useUnifiedStore()
  const segments = relativePath.split('/')
  const fileName = segments.pop()
  for (const segment of segments) {
    const directory = store
      .getDirectoryContent(directoryId)
      .find((item) => item.type === 'directory' && store.getDirectory(item.id)?.name === segment)
    if (!directory) throw new Error(`Effect directory not found: ${relativePath}`)
    directoryId = directory.id
  }
  const entry = store
    .getDirectoryContent(directoryId)
    .find((item) => item.type === 'asset' && store.getAsset(item.id)?.name === fileName)
  if (!entry) throw new Error(`Effect file not found: ${relativePath}`)
  const saved = await store.saveTextContent(entry.id, content)
  if (!saved.success) throw new Error(saved.error)
}

/** 返回当前已编译实例中的效果包文件正文；未编译时为 null。 */
export function compiledEffectFile(itemId: string, fileName: string): string | null {
  const item = useUnifiedStore().getCustomEffectItem(itemId)
  const content = item?.runtime.effectInstance?.effectPackage.files[fileName]
  return typeof content === 'string' ? content : null
}

export function selectLibraryDirectory(directoryId: string): void {
  useUnifiedStore().selectLibraryAsset(directoryId)
}

/** 走普通参数链路写入槽位，用于验收撤销/重做与失效态渲染。 */
export async function setEffectSlotParam(
  itemId: string,
  paramKey: string,
  value: string,
): Promise<unknown> {
  const store = useUnifiedStore()
  const before = { ...(store.getCustomEffectItem(itemId)?.effectParams ?? {}) }
  await store.setCustomEffectParams(itemId, { ...before, [paramKey]: value }, before)
  return store.getCustomEffectItem(itemId)?.effectParams?.[paramKey]
}

export async function checkEffectOutput(
  operation: 'capture' | 'captureMany' | 'export',
  frame = 0,
) {
  const store = useUnifiedStore()
  const previous = store.customEffectItems.map((item) => item.runtime.effectInstance)
  try {
    if (operation === 'capture') {
      await store.captureTimelineFrame(frame)
    } else if (operation === 'captureMany') {
      await store.captureTimelineFrames([frame, frame + 1])
    } else {
      await new Promise<void>((resolve, reject) => {
        exportProjectWithCancel(
          {
            exportType: 'video',
            videoWidth: 64,
            videoHeight: 64,
            projectName: 'Effect output',
            frameRate: 2,
            timelineItems: store.timelineItems,
            customEffectItems: store.customEffectItems,
            recompilePreviewPackage: store.recompileCustomEffectPackage,
            tracks: store.tracks,
            getMediaItem: (id) => store.getMediaItem(id),
            videoQuality: QUALITY_MEDIUM,
            audioQuality: QUALITY_MEDIUM,
          },
          resolve,
          reject,
        )
      })
    }
    const rebuilt = store.customEffectItems.every(
      ({ runtime }, i) => runtime.effectInstance && runtime.effectInstance !== previous[i],
    )
    return { ok: true, rebuilt }
  } catch (error) {
    if (!(error instanceof CustomEffectCompilationError)) throw error
    return { ok: false, failures: error.failures }
  }
}

/** 记录成功完成的渲染请求，区分预览实例和截帧、导出持有的独立快照。 */
export async function sampleEffectTiming(itemId: string) {
  const store = useUnifiedStore()
  const preview: CustomEffectTiming[] = []
  const capture: CustomEffectTiming[] = []
  const video: CustomEffectTiming[] = []
  let offscreen = capture
  const render = CustomEffectRegistry.prototype.render
  CustomEffectRegistry.prototype.render = async function (item, request) {
    await render.call(this, item, request)
    if (item.id !== itemId) return
    const samples = item === store.getCustomEffectItem(itemId) ? preview : offscreen
    samples.push(request.timing)
  }
  try {
    for (const target of [45, 90, 15]) {
      store.seekToFrame(target)
      const expected = target === 90 ? 89 : target
      const deadline = performance.now() + 5000
      while (preview.at(-1)?.timelineFrame !== expected) {
        if (performance.now() > deadline) throw new Error('Missing preview frame ' + expected)
        await new Promise(requestAnimationFrame)
      }
    }
    await store.captureTimelineFrames([45, 90, 15])
    offscreen = video
    await checkEffectOutput('export')
    return { preview, capture, video }
  } finally {
    CustomEffectRegistry.prototype.render = render
  }
}

export async function createClipTitleFixture() {
  const { importVideo, selectTrackingClip } = await import('./opfsHarness')
  const { mediaId } = await importVideo()
  await selectTrackingClip(mediaId, 28, 90)
  await createSelectedEffectItem('blank', 'Long effect name for timeline scrolling', 5)
  const store = useUnifiedStore()
  store.setZoomLevel(store.totalDurationFrames / 90, store.TimelineContentWidth)
}

export async function createSpotlightFixture() {
  const { importVideo, selectTrackingClip } = await import('./opfsHarness')
  const { run } = await import('./ptcHarness')
  const store = useUnifiedStore()
  const { mediaId } = await importVideo()
  await selectTrackingClip(mediaId, 28)
  const clip = store.getTimelineItem('tracking')!
  if (clip.mediaType !== 'video') throw Error('Expected video')
  Object.assign(clip.baseRenderConfig.visual, { x: 0, y: 0, rotation: 0, width: 480, height: 360 })
  store.seekToFrame(0)
  const { itemId } = await createSelectedEffectItem('blank', 'Spotlight')
  const result = await run({
    script: `
    const root = '/Spotlight/'
    const config = JSON.parse(fs.readText(root+'config.json').content)
    config.files.push('points.json')
    fs.write(root+'points.json', [440/640,null,200/640])
    fs.write(root+'config.json', config)
    const main = fs.readText(root+'main.js').content
    fs.writeText(root+'main.js', main.slice(0,main.indexOf('return { draw }')) + options.script)
    fs.writeText(root+'shaders/effect.frag',options.shader)
    const result = effects.compile('/Spotlight')
    if (!result.compiledItemCount || result.failures.length) throw Error(JSON.stringify(result))
  `,
    options: {
      script: `return { draw, points:rg.loadJSON('points.json') }
      }
      export function render(ctx, { draw, points }) {
        draw.setUniform('u_x', {type:'float',value:points[ctx.frame] ?? -1})
      }`,
      shader: `#version 300 es
      precision highp float;
      in vec2 v_uv;
      uniform sampler2D u_input;
      uniform float u_x;
      out vec4 outColor;
      void main() {
        vec4 base = texture(u_input,v_uv);
        outColor = u_x < 0.0 || abs(v_uv.x-u_x)<0.07 ? base : vec4(0.0,0.0,0.0,1.0);
      }`,
    },
  })
  if (result.failure) throw Error(JSON.stringify(result.failure))
  await store.resizeCustomEffectItem(itemId, { timelineStartTime: 0, timelineEndTime: 3 })
  return itemId
}

export async function spotlightPixels(exportMp4: boolean) {
  const store = useUnifiedStore()
  const frames = [2, 0, 1, 3]
  const width = exportMp4 ? 320 : 640
  const ctx = new OffscreenCanvas(width, (width * 9) / 16).getContext('2d')!
  const read = () =>
    [200, 320, 440].map(
      (x) => ctx.getImageData((x * width) / 640, ctx.canvas.height / 2, 1, 1).data[0] > 180,
    )
  const results = []
  if (!exportMp4) {
    for (const blob of await store.captureTimelineFrames(frames)) {
      const image = await createImageBitmap(blob)
      ctx.drawImage(image, 0, 0)
      image.close()
      results.push(read())
    }
    return results
  }
  const { ExportManager } = await import('@/core/utils/projectExporter')
  const { Input, MP4, BlobSource, VideoSampleSink } = await import('mediabunny')
  const manager = new ExportManager({
    exportType: 'video',
    videoWidth: width,
    videoHeight: ctx.canvas.height,
    projectSize: store.videoResolution,
    projectName: 'Spotlight',
    timelineItems: store.timelineItems,
    customEffectItems: store.customEffectItems,
    recompilePreviewPackage: store.recompileCustomEffectPackage,
    tracks: store.tracks,
    getMediaItem: store.getMediaItem,
    videoQuality: QUALITY_MEDIUM,
    audioQuality: QUALITY_MEDIUM,
  })
  const bytes = await manager.export()
  const input = new Input({
    source: new BlobSource(new Blob([new Uint8Array(bytes)])),
    formats: [MP4],
  })
  try {
    const sink = new VideoSampleSink((await input.getPrimaryVideoTrack())!)
    for (const frame of frames) {
      const sample = await sink.getSample((frame + 0.5) / 30)
      if (!sample) throw Error('Missing exported frame')
      sample.draw(ctx, 0, 0)
      sample.close()
      results.push(read())
    }
    return results
  } finally {
    input.dispose()
  }
}

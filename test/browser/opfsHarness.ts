import { sourceSpan, clipTime } from '@/core/tracking/time'
import { sourceTimes } from '@/core/tracking/reader'
// 仅由测试开发服务器加载，应用入口不会导入或注册这些方法。
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { unifiedProjectManager } from '@/core/managers/project/UnifiedProjectManager'
import { useUnifiedStore } from '@/core/unifiedStore'
import { indexedDBService } from '@/core/storage/IndexedDBService'
import { createMediaFileImportService } from '@/core/media-import/MediaFileImportService'
import { assetPersistenceService } from '@/core/asset/persistence'
import { readSubjectTrack, writeSubjectTrack } from '@/core/tracking/storage'
import { validateSubjectTracks, type Frames } from '@/core/tracking/track'
import type { VideoResolution } from '@/core/types'
import {
  clearVisualBlendIntensityOverlay,
  clearVisualPositionOverlay,
  setVisualBlendIntensityOverlay,
  setVisualPositionOverlay,
} from '@/core/property-system/render-state'
import router from '@/router'

export { fileSystemService }

export async function createProject(videoResolution?: VideoResolution) {
  const project = await unifiedProjectManager.createProject(
    'OPFS media regression',
    videoResolution ? { settings: { videoResolution, timelineDurationFrames: 1800 } } : undefined,
  )
  await router.push(`/editor/${project.id}`)
  return project.id
}

export function projectReady() {
  const store = useUnifiedStore()
  return store.isProjectSettingsReady && store.isProjectTimelineReady
}

async function digest(blob: Blob) {
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function inspectMedia(mediaId: string) {
  const store = useUnifiedStore()
  await store.ensureMediaReady(mediaId)
  const item = store.getMediaItem(mediaId)
  const bunny = item?.runtime.bunny?.bunnyMedia
  if (!item || !bunny) throw new Error('Imported video was not decoded')
  const frame = await bunny.videoGetSample()?.(0)
  if (!frame) throw new Error('Video has no decodable frame')
  const canvas = new OffscreenCanvas(64, 48)
  const context = canvas.getContext('2d')!
  try {
    frame.draw(context, 0, 0)
    const pixel = Array.from(context.getImageData(32, 24, 1, 1).data)
    const blob = await fileSystemService.readFileAsBlob(
      fileSystemService.paths.getAssetContentPath(store.projectId, item),
    )
    return {
      mediaId: item.id,
      status: item.mediaStatus,
      width: bunny.width,
      height: bunny.height,
      duration: bunny.duration,
      bytes: blob.size,
      digest: await digest(blob),
      pixel,
    }
  } finally {
    frame.close()
  }
}

export async function importVideo(name = 'red.webm') {
  const store = useUnifiedStore()
  const response = await fetch('/test/browser/fixtures/' + name)
  if (!response.ok) throw new Error('Missing video fixture')
  const blob = await response.blob()
  const item = await createMediaFileImportService(store).importFile(
    new File([blob], name, { type: blob.type }),
    undefined,
    { waitUntilReady: true },
  )
  store.disableAutoSave()
  await store.saveCurrentProject({
    configChanged: true,
    contentChanged: true,
    directoryChanged: true,
  })
  return { ...(await inspectMedia(item.id)), originalDigest: await digest(blob) }
}

export async function writeCheckpoint() {
  const projectId = useUnifiedStore().projectId
  const canvas = new OffscreenCanvas(4, 4)
  canvas.getContext('2d')!.fillRect(0, 0, 4, 4)
  const image = await canvas.convertToBlob({ type: 'image/png' })
  const attachmentPath = await fileSystemService.writeAgentAttachment(
    projectId,
    'fixture',
    'image/png',
    image,
  )
  await indexedDBService.transaction('handles', 'readwrite', (store) =>
    store.put({ marker: 'saved' }, 'opfs-isolation'),
  )
  localStorage.setItem('opfs-isolation', 'saved')
  return { projectId, attachmentPath, imageDigest: await digest(image) }
}

export async function readCheckpoint(projectId: string, attachmentPath: string) {
  const image = await fileSystemService.readAgentAttachment(projectId, 'fixture', attachmentPath)
  return { imageDigest: await digest(image), ...(await isolationState()) }
}

export async function isolationState() {
  const record = await indexedDBService.transaction<{ marker?: string } | undefined>(
    'handles',
    'readonly',
    (store) => store.get('opfs-isolation'),
  )
  return {
    projects: (await unifiedProjectManager.listProjects()).map((project) => project.id),
    marker: record?.marker ?? null,
    localStorage: localStorage.getItem('opfs-isolation'),
  }
}

export async function selectTrackingClip(
  mediaId?: string,
  endFrame = 5,
  timelineFrames = endFrame - 4,
  startFrame = 4,
) {
  const store = useUnifiedStore()
  if (mediaId) {
    const { createTemporaryVideoTimelineItem } = await import(
      '@/core/jobs/resolvers/mediaIndexingShared'
    )
    const { setupTimelineItemBunny } = await import('@/core/bunnyUtils/timelineItemSetup')
    const media = store.getMediaItem(mediaId)
    if (!media || media.mediaType !== 'video') throw Error('Expected a video')
    const clip = createTemporaryVideoTimelineItem(
      { ...media, mediaType: 'video' },
      startFrame,
      endFrame,
      'tracking',
    )
    clip.timeRange.timelineEndTime = timelineFrames
    clip.trackId = store.tracks.find((track) => track.type === 'video')!.id
    // The picker must still use 64×48 source pixels after the clip is scaled and rotated.
    Object.assign(clip.baseRenderConfig.visual, { width: 960, height: 720, rotation: 30 })
    await setupTimelineItemBunny(clip, media)
    await store.addTimelineItem(clip)
  }
  await store.ensureTimelineItemReady('tracking')
  store.selectTimelineSelection('clip:tracking')
  const item = store.getTimelineItem('tracking')!
  const context = assetPersistenceService.captureContext()
  const asset = store.getMediaItem(item.mediaItemId)!
  const tracks = await Promise.all(
    (asset.metadata?.subjectTracks ?? []).map(async (track) => ({
      id: track.id,
      name: track.name,
      frames: (
        await readSubjectTrack(
          context,
          asset.id,
          track,
          await sourceTimes(asset.runtime.bunny!.bunnyMedia!),
        )
      ).frames,
    })),
  )
  return { tracks, animation: item.animation }
}

export async function copyAndTrimTrack() {
  const store = useUnifiedStore()
  const original = store.getTimelineItem('tracking')!
  const frames: Frames = {}
  for (let i = 4; i < 10; i++) frames[i] = { box: [8, 8, 16, 16], score: i === 4 ? 0.2 : 1 }
  const media = store.getMediaItem(original.mediaItemId)!
  const context = assetPersistenceService.captureContext()
  const track = await writeSubjectTrack(
    context,
    media.id,
    {
      id: 'original',
      name: 'Subject',
      frames,
    },
    await sourceTimes(media.runtime.bunny!.bunnyMedia!),
  )
  await assetPersistenceService.commitSubjectTrack(media, context, undefined, track)
  await store.duplicateTimelineItemWithHistory(original.id)
  const copy = store.timelineItems.find((item) => item.id !== original.id)!
  await store.ensureTimelineItemReady(copy.id)
  await store.resizeTimelineItemWithHistory(copy.id, {
    ...copy.timeRange,
    clipStartTime: 8,
    timelineStartTime: copy.timeRange.timelineStartTime + 4,
  })
  store.selectTimelineSelection('clip:' + copy.id)
  return store.getMediaItem(copy.mediaItemId)!.metadata!.subjectTracks![0].id
}

export async function saveTrackingProject() {
  await useUnifiedStore().saveCurrentProject({ contentChanged: true })
}

export async function trackingFragments(action?: number[] | 'undo' | 'redo') {
  const store = useUnifiedStore()
  if (action) {
    const fs = fileSystemService
    const read = fs.readFileAsBlob
    const write = fs.writeFile
    const check = (path: string) => {
      if (path.endsWith('.bin')) throw Error('Unexpected track I/O during a clip operation')
    }
    fs.readFileAsBlob = function (path) {
      check(path)
      return read.call(fs, path)
    }
    fs.writeFile = function (path, ...args) {
      check(path)
      return write.call(fs, path, ...args)
    }
    try {
      if (Array.isArray(action)) await store.splitTimelineItemAtTimeWithHistory('tracking', action)
      else await store[action]()
    } finally {
      fs.readFileAsBlob = read
      fs.writeFile = write
    }
  }
  const context = assetPersistenceService.captureContext()
  const clips = await Promise.all(
    store.timelineItems.map(async ({ id, timeRange, mediaItemId }) => {
      const start = timeRange.clipStartTime,
        end = timeRange.clipEndTime
      const asset = store.getMediaItem(mediaItemId)!
      const pts = await sourceTimes(asset.runtime.bunny!.bunnyMedia!)
      const span = sourceSpan(pts, clipTime(timeRange))
      const tracks = await Promise.all(
        (asset.metadata?.subjectTracks ?? []).map(async (track) => ({
          id: track.id,
          frames: Object.keys((await readSubjectTrack(context, asset.id, track, pts)).frames)
            .map(Number)
            .filter((i) => i >= span.start && i < span.end),
        })),
      )
      return { id, start, end, tracks: tracks.filter((t) => t.frames.length) }
    }),
  )
  return clips.sort((a, b) => a.start - b.start)
}

export async function trackingDiskState() {
  const { projectId } = useUnifiedStore()
  const fs = fileSystemService
  const text = await fs.readFile(fs.paths.getProjectTimelinePath(projectId))
  if (text.includes('subjectTracks')) throw Error('Track data leaked into timeline')
  const { metaFiles } = await assetPersistenceService.scanProjectMeta()
  const tracks = metaFiles.flatMap((meta) => {
    const records = meta.metadata?.subjectTracks
    validateSubjectTracks(records)
    return (records ?? []).map((track) => ({ mediaItemId: meta.id, track }))
  })
  const files: Record<string, number> = {}
  for (const entry of await fs.listDirectory(fs.paths.getTrackingDirPath(projectId))) {
    const blob = await fs.readFileAsBlob(entry.path)
    if (
      !fs.paths.isTrackingDataFileName(entry.name) ||
      !entry.name.endsWith(`-${await digest(blob)}.bin`)
    ) {
      throw Error('Invalid tracking filename or checksum on disk')
    }
    files[entry.name] = blob.size
  }
  return { tracks, files }
}

export function failNextTrackWrite(extension = '.bin') {
  const fs = fileSystemService
  const write = fs.writeFile
  fs.writeFile = async function (path, ...args) {
    if (path.endsWith(extension)) {
      fs.writeFile = write
      throw new DOMException('Disk full', 'QuotaExceededError')
    }
    return write.call(fs, path, ...args)
  }
}

let restoreFile: (() => Promise<void>) | undefined
export async function damageTrack(restore = false) {
  if (restore) return restoreFile!()
  const store = useUnifiedStore()
  const fs = fileSystemService
  const media = store.getMediaItem(store.getTimelineItem('tracking')!.mediaItemId)!
  const track = media.metadata!.subjectTracks![0]
  const path = fs.paths.getTrackingDataPath(store.projectId, media.id, track.dataHash)
  const blob = new Blob([await (await fs.readFileAsBlob(path)).arrayBuffer()])
  restoreFile = () => fs.writeFile(path, blob)
  await fs.writeFile(path, blob.slice(0, 8))
}

export function trackingHistory() {
  const store = useUnifiedStore()
  return { summary: store.getHistorySummary(), canRedo: store.canRedo }
}

export async function removeTrackingClip() {
  await useUnifiedStore().removeTimelineItemWithHistory('tracking')
  await saveTrackingProject()
}

export async function middleTrack() {
  const store = useUnifiedStore()
  const clip = store.getTimelineItem('tracking')!
  const media = store.getMediaItem(clip.mediaItemId)!
  const context = assetPersistenceService.captureContext()
  const frames: Frames = {}
  for (let i = 0; i < 20; i++) frames[i] = { box: [4, 4, 12, 12], score: 0.9 }
  const track = await writeSubjectTrack(
    context,
    media.id,
    { id: 'middle', name: 'Middle', frames },
    await sourceTimes(media.runtime.bunny!.bunnyMedia!),
  )
  await assetPersistenceService.commitSubjectTrack(media, context, undefined, track)
  const gap = await writeSubjectTrack(
    context,
    media.id,
    {
      id: 'gap',
      name: 'Track 3',
      frames: { 1: frames[1], 18: frames[18] },
    },
    await sourceTimes(media.runtime.bunny!.bunnyMedia!),
  )
  await assetPersistenceService.commitSubjectTrack(media, context, undefined, gap)
  await store.duplicateTimelineItemWithHistory(clip.id)
  await store.undo()
  store.selectTimelineSelection('clip:tracking')
  return trackingHistory()
}

export async function createMotionClips(mediaId: string) {
  const store = useUnifiedStore()
  await selectTrackingClip(mediaId, 28)
  const source = store.getTimelineItem('tracking')!
  const asset = store.getMediaItem(mediaId)!
  const context = assetPersistenceService.captureContext()
  const track = await writeSubjectTrack(
    context,
    mediaId,
    {
      id: 'runner',
      name: 'Runner',
      frames: {
        4: { box: [44, 20, 8, 8], score: 1 },
        6: { box: [10, 18, 12, 12], score: 1 },
      },
    },
    await sourceTimes(asset.runtime.bunny!.bunnyMedia!),
  )
  await assetPersistenceService.commitSubjectTrack(asset, context, undefined, track)
  const ids = new Set(store.tracks.map((track) => track.id))
  await store.addTrackWithHistory('video')
  const targetTrack = store.tracks.find((track) => !ids.has(track.id))!
  await store.duplicateTimelineItemWithHistory(source.id, 0, targetTrack.id)
  const target = store.timelineItems.find((item) => item.id !== source.id)!
  await store.ensureTimelineItemReady(target.id)
  store.setTimelineItemTimeRangeForCmd(target.id, source.timeRange)
  if (target.mediaType !== 'video') throw Error('Expected a video')
  Object.assign(source.baseRenderConfig.visual, {
    x: 0,
    y: 0,
    rotation: 0,
    width: 960,
    height: 720,
  })
  Object.assign(target.baseRenderConfig.visual, {
    x: 20,
    y: 0,
    rotation: 0,
    width: 120,
    height: 90,
  })
  store.selectTimelineSelection('clip:' + target.id)
  store.seekToFrame(0)
  return target.id
}

// 复制已绑定的片段，让副本保留原来源。两层各贡献 ±120 像素。
export async function duplicateMotionFollower(id: string) {
  const store = useUnifiedStore()
  const original = store.getTimelineItem(id)!
  const root = store.getTimelineItem('tracking')!
  const tracks = new Set(store.tracks.map((track) => track.id))
  await store.addTrackWithHistory('video')
  const track = store.tracks.find((track) => !tracks.has(track.id))!
  await store.duplicateTimelineItemWithHistory(id, 0, track.id)
  const copy = store.timelineItems.find((clip) => clip.trackId === track.id)!
  await store.ensureTimelineItemReady(copy.id)
  store.setTimelineItemTimeRangeForCmd(copy.id, original.timeRange)
  if (copy.mediaType !== 'video' || root.mediaType !== 'video') throw Error('Expected videos')
  for (const clip of [root, copy]) {
    Object.assign(clip.baseRenderConfig.visual, { x: 0, width: 480, height: 360 })
  }
  store.selectTimelineSelection('clip:' + id)
  return copy.id
}

export async function motionAction(id: string, action?: string | number) {
  const store = useUnifiedStore()
  const target = store.getTimelineItem(id)!
  if (typeof action === 'number') store.seekToFrame(action)
  if (action === 'undo') await store.undo()
  if (action === 'redo') await store.redo()
  if (action === 'select') {
    await store.ensureTimelineItemReady('tracking')
    await store.ensureTimelineItemReady(id)
    store.selectTimelineSelection('clip:' + id)
    store.seekToFrame(0)
  }
  if (action === 'preview') {
    setVisualPositionOverlay(store.getTimelineItem('tracking')!, { x: 100 })
    setVisualBlendIntensityOverlay(target, 0)
  }
  if (action === 'hide') store.toggleTrackVisibility(target.trackId)
  if (action === 'endPreview') {
    clearVisualPositionOverlay(store.getTimelineItem('tracking')!)
    clearVisualBlendIntensityOverlay(target)
  }
  if (action === 'split') await store.splitTimelineItemAtTimeWithHistory('tracking', [2])
  if (action === 'delete') {
    const asset = store.getMediaItem(target.mediaItemId)!
    await assetPersistenceService.commitSubjectTrack(
      asset,
      assetPersistenceService.captureContext(),
      asset.metadata!.subjectTracks![0],
      undefined,
    )
  }
  return {
    selected: store.selectedClipTimelineItemId,
    binding: target.motionFollow,
    previewBlend: target.runtime.overlay?.visual?.blendIntensity,
    x: target.runtime.motion?.origin?.x ?? 0,
    status: target.runtime.motion?.status,
    scale: target.runtime.motion?.scale,
  }
}

// 隐藏来源后，红色区域只来自跟随素材。直接量像素，避免把选框或 runtime 倍率当成渲染结果。
function motionGeometry(ctx: OffscreenCanvasRenderingContext2D) {
  const { width, height } = ctx.canvas
  // MP4 的 4:2:0 色度采样会混合边缘的红色和黑色，按两种颜色的中点分界。
  const threshold = 128
  const row = ctx.getImageData(0, height / 2, width, 1).data
  let left = width
  let right = -1
  for (let x = 0; x < width; x++) {
    if (row[4 * x] < threshold) continue
    left = Math.min(left, x)
    right = x
  }
  if (right < 0) throw new Error('Missing follower pixels')
  const center = (left + right + 1) / 2
  const column = ctx.getImageData(center, 0, 1, height).data
  let rows = 0
  for (let y = 0; y < height; y++) if (column[4 * y] >= threshold) rows++
  return { x: center - width / 2, width: right - left + 1, height: rows }
}

export async function motionPreviewGeometry() {
  const { PresentPass } = await import('@/core/webgl2/passes/PresentPass')
  const store = useUnifiedStore()
  const trackId = store.getTimelineItem('tracking')!.trackId
  const render = PresentPass.prototype.render
  store.toggleTrackVisibility(trackId)
  try {
    // 在浏览器清空 WebGL 默认帧缓冲之前读取预览，不包含 DOM 选框。
    return await new Promise<ReturnType<typeof motionGeometry>>((resolve, reject) => {
      PresentPass.prototype.render = function (ctx) {
        render.call(this, ctx)
        if (ctx.frame !== store.currentFrame) return
        try {
          const canvas = new OffscreenCanvas(ctx.canvasWidth, ctx.canvasHeight)
          const copy = canvas.getContext('2d')!
          copy.drawImage(ctx.gl.canvas, 0, 0)
          resolve(motionGeometry(copy))
        } catch (error) {
          reject(error)
        }
      }
    })
  } finally {
    PresentPass.prototype.render = render
    store.toggleTrackVisibility(trackId)
  }
}

// 让离屏输出从冷缓存开始，在轨迹读取完成前禁止提交第一帧。
export async function motionPixels(exportMp4 = false, failRead = false) {
  const { WebGLExportRenderer } = await import('@/core/utils/WebGLExportRenderer')
  const store = useUnifiedStore()
  const source = store.getTimelineItem('tracking')!
  const media = store.getMediaItem(source.mediaItemId)!
  const fs = fileSystemService
  const read = fs.readFileAsBlob
  const render = WebGLExportRenderer.prototype.render
  let loaded = false
  delete media.runtime.trackingCache
  fs.readFileAsBlob = async function (path) {
    if (!path.endsWith('.bin')) return read.call(fs, path)
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    if (failRead) throw new Error('Simulated track read failure')
    const data = await read.call(fs, path)
    loaded = true
    return data
  }
  WebGLExportRenderer.prototype.render = function (...args) {
    if (!loaded) throw new Error('Offscreen render started before track load')
    return render.apply(this, args)
  }
  store.toggleTrackVisibility(source.trackId)
  try {
    if (exportMp4) {
      const { ExportManager } = await import('@/core/utils/projectExporter')
      const { Input, MP4, QUALITY_MEDIUM, BlobSource, VideoSampleSink } = await import('mediabunny')
      const exporter = new ExportManager({
        exportType: 'video',
        videoWidth: 720,
        videoHeight: 360,
        projectName: 'Motion follow',
        timelineItems: store.timelineItems,
        tracks: store.tracks,
        getMediaItem: store.getMediaItem,
        videoQuality: QUALITY_MEDIUM,
        audioQuality: QUALITY_MEDIUM,
      })
      const bytes = await exporter.export()
      const input = new Input({
        source: new BlobSource(new Blob([new Uint8Array(bytes)])),
        formats: [MP4],
      })
      try {
        const sink = new VideoSampleSink((await input.getPrimaryVideoTrack())!)
        const ctx = new OffscreenCanvas(720, 360).getContext('2d')!
        const results = []
        for (const frame of [0, 1, 2]) {
          const sample = await sink.getSample((frame + 0.5) / 30)
          if (!sample) throw Error('Missing exported frame')
          sample.draw(ctx, 0, 0)
          sample.close()
          results.push(motionGeometry(ctx))
        }
        return results
      } finally {
        input.dispose()
      }
    }
    const frames = await store.captureTimelineFrames([0, 1, 2])
    return await Promise.all(
      frames.map(async (blob) => {
        const image = await createImageBitmap(blob)
        const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d')!
        ctx.drawImage(image, 0, 0)
        image.close()
        return motionGeometry(ctx)
      }),
    )
  } finally {
    fs.readFileAsBlob = read
    WebGLExportRenderer.prototype.render = render
    delete media.runtime.trackingCache
    store.toggleTrackVisibility(source.trackId)
  }
}

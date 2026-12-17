// 仅由测试开发服务器加载，应用入口不会导入或注册这些方法。
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { unifiedProjectManager } from '@/core/managers/project/UnifiedProjectManager'
import { useUnifiedStore } from '@/core/unifiedStore'
import { indexedDBService } from '@/core/storage/IndexedDBService'
import { createMediaFileImportService } from '@/core/media-import/MediaFileImportService'
import { assetPersistenceService } from '@/core/asset/persistence'
import { readSubjectTrack, writeSubjectTrack } from '@/core/tracking/storage'
import { validateSubjectTracks, type Frames } from '@/core/tracking/track'
import router from '@/router'

export { fileSystemService }

export async function createProject() {
  const project = await unifiedProjectManager.createProject('OPFS media regression')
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

export async function importVideo() {
  const store = useUnifiedStore()
  const response = await fetch('/test/browser/fixtures/red.webm')
  if (!response.ok) throw new Error('Missing video fixture')
  const blob = await response.blob()
  const item = await createMediaFileImportService(store).importFile(
    new File([blob], 'red.webm', { type: 'video/webm' }),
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
      4,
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
      frames: (await readSubjectTrack(context, asset.id, track)).frames,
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
  const track = await writeSubjectTrack(context, media.id, {
    id: 'original',
    name: 'Subject',
    frames,
  })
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
      const tracks = await Promise.all(
        (asset.metadata?.subjectTracks ?? []).map(async (track) => ({
          id: track.id,
          frames: Object.keys((await readSubjectTrack(context, asset.id, track)).frames)
            .map(Number)
            .filter((i) => i >= start && i < end),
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
  const track = await writeSubjectTrack(context, media.id, { id: 'middle', name: 'Middle', frames })
  await assetPersistenceService.commitSubjectTrack(media, context, undefined, track)
  const gap = await writeSubjectTrack(context, media.id, {
    id: 'gap',
    name: 'Track 3',
    frames: { 1: frames[1], 18: frames[18] },
  })
  await assetPersistenceService.commitSubjectTrack(media, context, undefined, gap)
  await store.duplicateTimelineItemWithHistory(clip.id)
  await store.undo()
  store.selectTimelineSelection('clip:tracking')
  return trackingHistory()
}

// 仅由测试开发服务器加载，应用入口不会导入或注册这些方法。
import { unifiedProjectManager } from '@/core/managers/project/UnifiedProjectManager'
import { useUnifiedStore } from '@/core/unifiedStore'
import router from '@/router'
import { createMediaFileImportService } from '@/core/media-import/MediaFileImportService'
import { customEffectPackageRepository } from '@/core/custom-effects/packageRepository'

export async function createEffectProject(): Promise<string> {
  const project = await unifiedProjectManager.createProject('Custom effect UI smoke')
  await router.push(`/editor/${project.id}`)
  return project.id
}

export function projectReady(): boolean {
  const store = useUnifiedStore()
  return store.isProjectSettingsReady && store.isProjectTimelineReady
}

export async function createSelectedEffectItem(
  presetId = 'neon-pulse',
  effectName = 'Smoke Effect',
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

  const item = await store.createCustomEffectItem(created.directoryId, effectTrack.id, 0)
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

export async function createImageSamplerEffect(): Promise<{
  directoryId: string
  mediaType: string
  mediaName: string
  packageBytes: number
  configFiles: string[]
}> {
  const store = useUnifiedStore()
  const currentDirId = store.currentDir?.id
  if (!currentDirId) throw new Error('No current library directory')

  const created = await store.createCustomEffect(
    'Image sampler smoke',
    currentDirId,
    'image-sampler',
  )
  if (!created.success) throw new Error(created.error)

  const assetsDirectory = store
    .getDirectoryContent(created.directoryId)
    .find((item) => item.type === 'directory' && store.getDirectory(item.id)?.name === 'assets')
  if (!assetsDirectory) throw new Error('assets directory missing')

  const mediaItem = store
    .getDirectoryContent(assetsDirectory.id)
    .find((item) => item.type === 'asset' && store.getAsset(item.id)?.family === 'media')
  if (!mediaItem) throw new Error('media image missing')
  const mediaAsset = store.getAsset(mediaItem.id)
  if (!mediaAsset || mediaAsset.family !== 'media') throw new Error('media image missing')

  const effectPackage = await customEffectPackageRepository.readPackage(created.directoryId)
  const image = effectPackage.files['assets/test-pattern.png']
  if (!(image instanceof Uint8Array)) throw new Error('package image is not binary')

  return {
    directoryId: created.directoryId,
    mediaType: mediaAsset.mediaType,
    mediaName: mediaAsset.name,
    packageBytes: image.length,
    configFiles: effectPackage.config.files,
  }
}

export async function createLutGradeEffect(): Promise<{
  directoryId: string
  assetFamily: string
  assetName: string
  packageBytes: number
  configFiles: string[]
}> {
  const store = useUnifiedStore()
  const currentDirId = store.currentDir?.id
  if (!currentDirId) throw new Error('No current library directory')

  const created = await store.createCustomEffect('LUT grade smoke', currentDirId, 'lut-grade')
  if (!created.success) throw new Error(created.error)

  const assetsDirectory = store
    .getDirectoryContent(created.directoryId)
    .find((item) => item.type === 'directory' && store.getDirectory(item.id)?.name === 'assets')
  if (!assetsDirectory) throw new Error('assets directory missing')

  const assetItem = store
    .getDirectoryContent(assetsDirectory.id)
    .find((item) => item.type === 'asset' && store.getAsset(item.id)?.name === 'cinematic.cube')
  if (!assetItem) throw new Error('LUT asset missing')
  const lutAsset = store.getAsset(assetItem.id)
  if (!lutAsset || lutAsset.family !== 'binary') throw new Error('LUT asset is not binary')

  const effectPackage = await customEffectPackageRepository.readPackage(created.directoryId)
  const lut = effectPackage.files['assets/cinematic.cube']
  if (!(lut instanceof Uint8Array)) throw new Error('package LUT is not binary')

  return {
    directoryId: created.directoryId,
    assetFamily: lutAsset.family,
    assetName: lutAsset.name,
    packageBytes: lut.length,
    configFiles: effectPackage.config.files,
  }
}

export async function saveEffectTextFile(
  directoryId: string,
  fileName: string,
  content: string,
): Promise<void> {
  const store = useUnifiedStore()
  const entry = store
    .getDirectoryContent(directoryId)
    .find((item) => item.type === 'asset' && store.getAsset(item.id)?.name === fileName)
  if (!entry) throw new Error(`Effect file not found: ${fileName}`)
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

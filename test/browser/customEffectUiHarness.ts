// 仅由测试开发服务器加载，应用入口不会导入或注册这些方法。
import { unifiedProjectManager } from '@/core/managers/project/UnifiedProjectManager'
import { useUnifiedStore } from '@/core/unifiedStore'
import router from '@/router'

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

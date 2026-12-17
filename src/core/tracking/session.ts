import { fileSystemService as fs } from '@/core/managers/filesystem/fileSystemService'
import { assetPersistenceService } from '@/core/asset/persistence'
import { resolveAssetMeta } from '@/core/asset/meta'
import { assetRegistry } from '@/core/asset/registryInstance'
import { hasUnsupportedTrackVersion } from './binary'
import { splitStoredTracks } from './track'

// Run before project hydration. A clip-free asset still owns all its binaries.
async function reclaimTracks(projectId: string, workspaceKey: string) {
  const directory = fs.paths.getTrackingDirPath(projectId)
  if (
    !(await fs.directoryExists(directory)) ||
    !(await fs.directoryExists(fs.paths.getAssetsDirPath(projectId)))
  )
    return
  const scan = await assetPersistenceService.scanProjectMeta({
    projectId,
    workspaceKey,
    assertActive() {
      if (fs.workspaceKey !== workspaceKey) throw new Error('工作区已切换')
    },
  })
  if (
    !scan.complete ||
    scan.hasEmptyFiles ||
    scan.invalidMetaFiles.length ||
    fs.workspaceKey !== workspaceKey
  )
    return
  const livePaths = new Set<string>()
  for (const meta of scan.metaFiles) {
    if (resolveAssetMeta(meta, assetRegistry).kind !== 'supported') return
    const tracks = meta.metadata?.subjectTracks
    if (tracks === undefined) continue
    if (meta.family !== 'media' || meta.metadata?.mediaType !== 'video') return
    const stored = splitStoredTracks(tracks)
    for (const legacy of stored.unsupported) {
      if (
        !legacy ||
        typeof legacy !== 'object' ||
        !('dataHash' in legacy) ||
        typeof legacy.dataHash !== 'string'
      )
        return
      livePaths.add(fs.paths.getTrackingDataPath(projectId, meta.id, legacy.dataHash))
    }
    for (const track of stored.tracks) {
      livePaths.add(fs.paths.getTrackingDataPath(projectId, meta.id, track.dataHash))
    }
  }
  for (const entry of await fs.listDirectory(directory)) {
    if (fs.workspaceKey !== workspaceKey) return
    if (entry.kind !== 'file' || !fs.paths.isTrackingDataFileName(entry.name)) continue
    const path = fs.paths.join(directory, entry.name)
    if (livePaths.has(path) || (await hasUnsupportedTrackVersion(await fs.readFileAsBlob(path))))
      continue
    await fs.deleteFile(path, { workspaceKey })
  }
}

/** Never sweep if another tab might have unsaved edits or pending writes. */
export async function openTrackingSession(projectId: string) {
  const locks = globalThis.navigator?.locks
  const workspaceKey = fs.workspaceKey
  if (!locks?.request || !workspaceKey) return
  const key = 'lightcut:tracking:' + JSON.stringify([workspaceKey, projectId])
  try {
    await locks.request(key, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
      if (lock && fs.workspaceKey === workspaceKey) await reclaimTracks(projectId, workspaceKey)
    })
  } catch (error) {
    console.warn('跳过主体轨迹文件清理', error)
  }
  let release!: () => void
  const closed = new Promise<void>((resolve) => {
    release = resolve
  })
  await new Promise<void>((resolve, reject) => {
    void locks
      .request(key, { mode: 'shared' }, () => {
        if (fs.workspaceKey !== workspaceKey) throw new Error('工作区已切换')
        resolve()
        return closed
      })
      .catch(reject)
  })
  return async () => {
    try {
      await fs.waitForProjectWrites(projectId, workspaceKey)
    } finally {
      release()
    }
  }
}

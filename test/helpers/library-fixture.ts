/**
 * 素材库路径工具的测试夹具：内存目录树 + 资产集合 + 文本正文，
 * 只实现工具实际调用的 store 方法，行为与统一仓库的公开语义一致。
 */

import { reactive } from 'vue'

export interface FixtureAsset {
  id: string
  name: string
  parentDirectoryId: string
  createdAt: string
  updatedAt: string
  family: string
  format: string
  content: {
    storageKind: 'text' | 'binary'
    extension: string
    mimeType?: string
    byteLength: number
  }
  [key: string]: unknown
}

export interface FixtureDirectory {
  id: string
  name: string
  parentId: string | null
  type: string
  createdAt: string
  childDirIds: string[]
}

interface FixtureTrack {
  id: string
  name: string
  type: 'video' | 'audio' | 'effect'
}

interface FixtureTimelineItem {
  id: string
  trackId: string
  mediaItemId?: string
  timeRange: {
    timelineStartTime: number
    timelineEndTime: number
    clipStartTime: number
    clipEndTime: number
  }
}

interface FixtureCustomEffectItem {
  id: string
  itemKind: 'custom-effect'
  effectDirectoryId: string
  trackId: string
  timeRange: {
    timelineStartTime: number
    timelineEndTime: number
    clipStartTime: number
    clipEndTime: number
  }
  effectParams: Record<string, unknown>
  runtime: { isInitialized: boolean }
}

export function createLibraryFixture() {
  const directories = reactive(new Map<string, FixtureDirectory>())
  const assets = reactive<FixtureAsset[]>([])
  const textContents = new Map<string, string>()
  const revisions = new Map<string, number>()
  const history: string[] = []
  const tracks = new Map<string, FixtureTrack>()
  const timelineItems = reactive<FixtureTimelineItem[]>([])
  const customEffectItems = reactive<FixtureCustomEffectItem[]>([])
  let idCounter = 0
  const now = '2026-12-08T00:00:00.000Z'

  const root: FixtureDirectory = {
    id: 'dir_root',
    name: '素材库',
    parentId: null,
    type: 'base',
    createdAt: now,
    childDirIds: [],
  }
  directories.set(root.id, root)

  function nextId(prefix: string): string {
    idCounter += 1
    return `${prefix}_${idCounter}`
  }

  function revisionOf(id: string): string {
    return `rev_${revisions.get(id) ?? 0}`
  }

  function touchRevision(id: string): string {
    revisions.set(id, (revisions.get(id) ?? 0) + 1)
    return revisionOf(id)
  }

  function addDirectory(name: string, parentId: string | null = root.id, type = 'base') {
    const directory: FixtureDirectory = {
      id: nextId('dir'),
      name,
      parentId,
      type,
      createdAt: now,
      childDirIds: [],
    }
    directories.set(directory.id, directory)
    if (parentId) directories.get(parentId)?.childDirIds.push(directory.id)
    return directory
  }

  function addTextAsset(name: string, parentId: string, content = ''): FixtureAsset {
    const ext = name.slice(name.lastIndexOf('.'))
    const asset: FixtureAsset = reactive({
      id: nextId('text'),
      name,
      parentDirectoryId: parentId,
      createdAt: now,
      updatedAt: now,
      family: 'text',
      format: `text${ext}`,
      content: {
        storageKind: 'text',
        extension: ext,
        mimeType: 'text/markdown',
        byteLength: new TextEncoder().encode(content).length,
      },
      ext,
    })
    assets.push(asset)
    textContents.set(asset.id, content)
    revisions.set(asset.id, 1)
    return asset
  }

  function addMediaAsset(
    name: string,
    parentId: string,
    mediaType: 'video' | 'image' | 'audio' = 'video',
    options: { duration?: number; width?: number; height?: number } = {},
  ): FixtureAsset {
    const ext = name.slice(name.lastIndexOf('.'))
    const asset: FixtureAsset = reactive({
      id: nextId('media'),
      name,
      parentDirectoryId: parentId,
      createdAt: now,
      updatedAt: now,
      family: 'media',
      format: `media${ext}`,
      mediaType,
      mediaStatus: 'ready',
      source: { type: 'user-selected' },
      runtime: {
        bunny: {
          originalWidth: options.width,
          originalHeight: options.height,
        },
      },
      duration: options.duration,
      content: {
        storageKind: 'binary',
        extension: ext,
        mimeType: mediaType === 'audio' ? 'audio/mpeg' : 'video/mp4',
        byteLength: 1024,
      },
      ext,
    })
    assets.push(asset)
    return asset
  }

  function addBinaryAsset(name: string, parentId: string, metadata: Record<string, unknown>) {
    const ext = name.slice(name.lastIndexOf('.'))
    const asset: FixtureAsset = reactive({
      id: nextId('binary'),
      name,
      parentDirectoryId: parentId,
      createdAt: now,
      updatedAt: now,
      family: 'binary',
      format: 'binary.cube',
      metadata,
      content: {
        storageKind: 'binary',
        extension: ext,
        mimeType: 'application/x-cube-lut',
        byteLength: 2048,
      },
      ext,
    })
    assets.push(asset)
    return asset
  }

  function addFontAsset(name: string, parentId: string, metadata: Record<string, unknown>) {
    const ext = name.slice(name.lastIndexOf('.'))
    const asset: FixtureAsset = reactive({
      id: nextId('font'),
      name,
      parentDirectoryId: parentId,
      createdAt: now,
      updatedAt: now,
      family: 'font',
      format: 'font.ttf',
      metadata,
      content: {
        storageKind: 'binary',
        extension: ext,
        mimeType: 'font/ttf',
        byteLength: 4096,
      },
      ext,
    })
    assets.push(asset)
    return asset
  }

  function getAllAssets() {
    return [...assets]
  }

  function getAsset(id: string) {
    return assets.find((asset) => asset.id === id)
  }

  function getDirectory(id: string) {
    return directories.get(id)
  }

  function getDirectoryContent(dirId: string) {
    const directory = directories.get(dirId)
    if (!directory) return []
    return [
      ...directory.childDirIds.map((id) => ({ id, type: 'directory' as const })),
      ...assets
        .filter((asset) => asset.parentDirectoryId === dirId)
        .map((asset) => ({ id: asset.id, type: 'asset' as const })),
    ]
  }

  function getSiblingItemNames(parentId: string | null, excludeId?: string) {
    return [
      ...(directories.get(parentId ?? '')?.childDirIds.map((id) => directories.get(id)?.name) ??
        []),
      ...assets
        .filter((asset) => asset.parentDirectoryId === parentId && asset.id !== excludeId)
        .map((asset) => asset.name),
    ].filter((name): name is string => Boolean(name))
  }

  function getHistorySummary() {
    return {
      commands: history.map((description, index) => ({ id: `cmd_${index}`, description })),
    }
  }

  function getTrack(id: string) {
    return tracks.get(id)
  }

  function ensureTextContent(id: string) {
    const content = textContents.get(id)
    if (content === undefined) {
      return { success: false as const, error: '正文文件缺失', code: 'content_missing' }
    }
    return { success: true as const, content, revision: revisionOf(id) }
  }

  function saveTextContentWithHistory(
    id: string,
    content: string,
    options: { expectedRevision?: string | null } = {},
  ) {
    const asset = getAsset(id)
    if (!asset) return { success: false as const, error: '文本资产不存在', code: 'path_not_found' }
    if (options.expectedRevision !== undefined && options.expectedRevision !== revisionOf(id)) {
      return { success: false as const, error: '正文已被其他操作修改', code: 'content_conflict' }
    }
    textContents.set(id, content)
    asset.content.byteLength = new TextEncoder().encode(content).length
    asset.updatedAt = now
    const revision = touchRevision(id)
    history.push(`保存文本：${asset.name}`)
    return { success: true as const, revision, historyDescription: `保存文本：${asset.name}` }
  }

  function createTextFile(request: {
    name: string
    ext: string
    parentDirectoryId: string
    content?: string
  }) {
    if (getSiblingItemNames(request.parentDirectoryId).some((name) => name === request.name)) {
      return { success: false as const, error: '同级已存在同名项目', code: 'duplicate_name' }
    }
    const asset = addTextAsset(request.name, request.parentDirectoryId, request.content ?? '')
    return { success: true as const, asset }
  }

  function removeAsset(id: string) {
    const index = assets.findIndex((asset) => asset.id === id)
    if (index >= 0) assets.splice(index, 1)
    textContents.delete(id)
    for (let i = timelineItems.length - 1; i >= 0; i -= 1) {
      if (timelineItems[i]!.mediaItemId === id) timelineItems.splice(i, 1)
    }
  }

  function deleteTextAssetWithHistory(id: string) {
    const asset = getAsset(id)
    if (!asset) throw new Error('文本资产不存在')
    removeAsset(id)
    history.push(`删除文本：${asset.name}`)
  }

  function createDirectoryWithHistory(name: string, parentId: string) {
    const directory = addDirectory(name, parentId)
    history.push(`创建文件夹：${name}`)
    return directory
  }

  function renameDirectoryWithHistory(id: string, name: string) {
    const directory = directories.get(id)
    if (!directory) throw new Error('文件夹不存在')
    directory.name = name
    history.push(`重命名文件夹：${name}`)
  }

  function renameAssetWithHistory(id: string, name: string) {
    const asset = getAsset(id)
    if (!asset) throw new Error('素材不存在')
    asset.name = name
    history.push(`重命名素材：${name}`)
  }

  function moveLibraryItemsWithHistory(
    items: Array<{ id: string; type: string }>,
    targetId: string,
  ) {
    for (const item of items) {
      if (item.type === 'directory') {
        const directory = directories.get(item.id)
        if (!directory || directory.parentId === null) throw new Error('不能移动根目录')
        const previous = directories.get(directory.parentId)
        if (previous) previous.childDirIds = previous.childDirIds.filter((id) => id !== item.id)
        directory.parentId = targetId
        directories.get(targetId)?.childDirIds.push(directory.id)
      } else {
        const asset = getAsset(item.id)
        if (!asset) throw new Error('素材不存在')
        asset.parentDirectoryId = targetId
      }
    }
    history.push('移动素材库项目')
  }

  function deleteEmptyDirectoryWithHistory(id: string) {
    const directory = directories.get(id)
    if (!directory) throw new Error('文件夹不存在')
    const parent = directories.get(directory.parentId ?? '')
    if (parent) parent.childDirIds = parent.childDirIds.filter((childId) => childId !== id)
    directories.delete(id)
    history.push(`删除空文件夹：${directory.name}`)
  }

  async function deleteDirectory(id: string) {
    const directory = directories.get(id)
    if (!directory) return { success: false, deletedMediaIds: [], error: '文件夹不存在' }
    const toDelete = [id]
    const deletedMediaIds: string[] = []
    for (let index = 0; index < toDelete.length; index += 1) {
      const current = directories.get(toDelete[index]!)
      if (!current) continue
      toDelete.push(...current.childDirIds)
      for (const asset of assets.filter((item) => item.parentDirectoryId === current.id)) {
        deletedMediaIds.push(asset.id)
        removeAsset(asset.id)
      }
    }
    const parent = directories.get(directory.parentId ?? '')
    if (parent) parent.childDirIds = parent.childDirIds.filter((childId) => childId !== id)
    for (const dirId of toDelete) directories.delete(dirId)
    return { success: true, deletedMediaIds }
  }

  async function createCustomEffect(name: string, parentId: string, presetId = 'parameter-demo') {
    const directory = addDirectory(name, parentId, 'custom-effect')
    addTextAsset('config.json', directory.id, '{"schemaVersion":2}')
    addTextAsset('main.lua', directory.id, 'return {}')
    if (presetId === 'parameter-demo') {
      addMediaAsset('test-pattern.png', directory.id, 'image', { width: 64, height: 64 })
      addBinaryAsset('cinematic.cube', directory.id, { size: 33 })
    }
    history.push(`创建效果包：${name}`)
    return { success: true as const, directoryId: directory.id }
  }

  async function createCustomEffectItem(
    directoryId: string,
    trackId: string,
    startFrame: number,
    durationFrames = 90,
  ) {
    const item = {
      id: nextId('effect'),
      itemKind: 'custom-effect',
      effectDirectoryId: directoryId,
      trackId,
      timeRange: {
        timelineStartTime: startFrame,
        timelineEndTime: startFrame + durationFrames,
        clipStartTime: 0,
        clipEndTime: durationFrames,
      },
      effectParams: {},
      runtime: { isInitialized: false },
    }
    customEffectItems.push(item)
    return item
  }

  function addTrack(track: FixtureTrack) {
    tracks.set(track.id, track)
    return track
  }

  function addTimelineItem(item: FixtureTimelineItem) {
    timelineItems.push(item)
    return item
  }

  function getMediaItem(id: string) {
    const asset = getAsset(id)
    return asset?.family === 'media' ? asset : undefined
  }

  function originalResolution(id: string) {
    const asset = getAsset(id)
    const width = asset?.runtime && (asset.runtime as Record<string, unknown>).bunny
    const bunny = width as { originalWidth?: number; originalHeight?: number } | undefined
    return bunny?.originalWidth && bunny?.originalHeight
      ? { width: bunny.originalWidth, height: bunny.originalHeight }
      : undefined
  }

  return {
    projectId: 'project',
    directories,
    assets,
    textContents,
    history,
    tracks,
    timelineItems,
    customEffectItems,
    root,
    addDirectory,
    addTextAsset,
    addMediaAsset,
    addBinaryAsset,
    addFontAsset,
    getAllAssets,
    getAsset,
    getDirectory,
    getDirectoryContent,
    getSiblingItemNames,
    getHistorySummary,
    getTrack,
    ensureTextContent,
    saveTextContentWithHistory,
    createTextFile,
    removeAsset,
    deleteTextAssetWithHistory,
    createDirectoryWithHistory,
    renameDirectoryWithHistory,
    renameAssetWithHistory,
    moveLibraryItemsWithHistory,
    deleteEmptyDirectoryWithHistory,
    deleteDirectory,
    createCustomEffect,
    createCustomEffectItem,
    recompileCustomEffectPackage: async (directoryId: string) => ({
      directoryId,
      compiledItemIds: customEffectItems
        .filter((item) => item.effectDirectoryId === directoryId)
        .map((item) => String(item.id)),
      failures: [],
    }),
    addTrack,
    addTimelineItem,
    getMediaItem,
    getVideoOriginalResolution: originalResolution,
    getImageOriginalResolution: originalResolution,
    addTimelineItemToStore: addTimelineItem,
    removeTimelineItem: (id: string) => {
      const index = timelineItems.findIndex((item) => item.id === id)
      if (index >= 0) timelineItems.splice(index, 1)
    },
    removeTimelineItemWithHistory: async (id: string) => {
      const index = timelineItems.findIndex((item) => item.id === id)
      if (index >= 0) timelineItems.splice(index, 1)
    },
    getTimelineItem: (id: string) => timelineItems.find((item) => item.id === id),
    getCustomEffectItem: (id: string) => customEffectItems.find((item) => item.id === id),
    moveCustomEffectItem: async (id: string, start: number, trackId: string) => {
      const item = customEffectItems.find((candidate) => candidate.id === id)
      if (!item) return
      const duration = item.timeRange.timelineEndTime - item.timeRange.timelineStartTime
      item.timeRange.timelineStartTime = start
      item.timeRange.timelineEndTime = start + duration
      item.timeRange.clipStartTime = 0
      item.timeRange.clipEndTime = duration
      item.trackId = trackId
    },
    trimCustomEffectItem: async (id: string, side: 'left' | 'right', frame: number) => {
      const item = customEffectItems.find((candidate) => candidate.id === id)
      if (!item) return
      if (side === 'left') item.timeRange.timelineStartTime = frame
      else item.timeRange.timelineEndTime = frame
      item.timeRange.clipStartTime = 0
      item.timeRange.clipEndTime = item.timeRange.timelineEndTime - item.timeRange.timelineStartTime
    },
    splitCustomEffectItem: async (id: string, frame: number) => {
      const item = customEffectItems.find((candidate) => candidate.id === id)
      if (
        !item ||
        frame <= item.timeRange.timelineStartTime ||
        frame >= item.timeRange.timelineEndTime
      ) {
        return false
      }
      const originalEnd = item.timeRange.timelineEndTime
      const originalStart = item.timeRange.timelineStartTime
      const right = {
        ...item,
        id: nextId('effect'),
        runtime: { isInitialized: false },
        timeRange: {
          ...item.timeRange,
          timelineStartTime: frame,
          clipStartTime: 0,
          clipEndTime: originalEnd - frame,
        },
      }
      item.timeRange.timelineEndTime = frame
      item.timeRange.clipStartTime = 0
      item.timeRange.clipEndTime = frame - originalStart
      customEffectItems.push(right)
      return true
    },
    removeCustomEffectItem: async (id: string) => {
      const index = customEffectItems.findIndex((item) => item.id === id)
      if (index >= 0) customEffectItems.splice(index, 1)
    },
    updateTimelineItemPosition: (id: string, start: number, trackId: string) => {
      const item = timelineItems.find((candidate) => candidate.id === id)
      if (item) {
        const duration = item.timeRange.timelineEndTime - item.timeRange.timelineStartTime
        item.timeRange.timelineStartTime = start
        item.timeRange.timelineEndTime = start + duration
        item.trackId = trackId
      }
    },
    setTimelineItemTimeRangeForCmd: (id: string, range: FixtureTimelineItem['timeRange']) => {
      const item = timelineItems.find((candidate) => candidate.id === id)
      if (item) item.timeRange = range
    },
    ensureTimelineItemResolved: async () => true,
    ensureMediaReady: async () => undefined,
    waitForMediaItemReady: async () => undefined,
    startBatch: (historyLabel: unknown) => {
      const commands: Array<{ execute(): Promise<void> }> = []
      return {
        addCommand(command: { execute(): Promise<void> }) {
          commands.push(command)
          return this
        },
        build() {
          return {
            historyLabel,
            async execute() {
              for (const command of commands) await command.execute()
            },
          }
        },
      }
    },
    executeBatchCommand: async (batch: { execute(): Promise<void> }) => batch.execute(),
  }
}

export type LibraryFixture = ReturnType<typeof createLibraryFixture>

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { loadProjectTimeline } from '@/core/utils/projectFileOperations'
import { MODULE_NAMES, type ModuleRegistry } from '@/core/modules/ModuleRegistry'
import { createUnifiedAutoSaveModule } from '@/core/modules/UnifiedAutoSaveModule'
import { createUnifiedProjectModule } from '@/core/modules/UnifiedProjectModule'

const storage = vi.hoisted(() => ({
  files: new Map<string, string>(),
  write: vi.fn(async (path: string, text: string) => {
    storage.files.set(path, text)
  }),
}))

const mediaLoader = vi.hoisted(() => ({
  loadAssetsFromMeta: vi.fn(async () => []),
}))

const persistence = vi.hoisted(() => ({
  initialize: vi.fn(async () => {}),
  captureContext: () => ({ assertActive() {} }),
}))

vi.mock('@/core/managers/filesystem/fileSystemService', async () => {
  const { PathResolver } = await import('@/core/filesystem/core/PathResolver')
  const paths = new PathResolver()
  return {
    fileSystemService: {
      paths,
      workspaceKey: 'workspace',
      checkPermission: async () => ({ hasAccess: true }),
      writeFile: storage.write,
      readFile: async (path: string) => {
        const content = storage.files.get(path)
        if (content === undefined) {
          const error = new Error(`File not found: ${path}`)
          error.name = 'NotFoundError'
          throw error
        }
        return content
      },
    },
  }
})

vi.mock('@/core/managers/media/MediaItemLoader', () => ({
  MediaItemLoader: class {},
  globalMediaItemLoader: mediaLoader,
}))

vi.mock('@/core/asset/persistence', () => ({
  assetPersistenceService: persistence,
}))

vi.mock('@/core/composables/useI18n', () => ({
  useAppI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('@/core/composables/useProjectThumbnailService', () => ({
  useProjectThumbnailService: () => ({ generateProjectThumbnail: vi.fn(async () => {}) }),
}))

vi.mock('@/core/jobs', () => ({
  shouldRecoverMediaIndexing: () => false,
}))

const TIMELINE = {
  tracks: [],
  timelineItems: [],
  customEffectItems: [],
}

/** 目录配置由 preloadProjectSettings 恢复，这里不预置，模拟设置尚未就绪。 */
function createTestModule() {
  const config = {
    projectId: ref(''),
    projectName: ref('Test'),
    projectDescription: ref(''),
    projectCreatedAt: ref('2026-01-01T00:00:00.000Z'),
    projectVersion: ref('4.0.0'),
    projectUpdatedAt: ref('2026-01-01T00:00:00.000Z'),
    videoResolution: ref('1080p'),
    timelineDurationFrames: ref(0),
  }
  const timelineItems = ref<
    {
      id: string
      mediaItemId: string
      timeRange: { timelineEndTime: number }
      runtime: { isInitialized: boolean }
    }[]
  >([])
  const modules = new Map<string, unknown>([
    [MODULE_NAMES.CONFIG, config],
    [MODULE_NAMES.TIMELINE, { timelineItems, customEffectItems: ref([]) }],
    [MODULE_NAMES.TRACK, { tracks: ref([]), addTrack: vi.fn() }],
    [MODULE_NAMES.MEDIA_ASSET, { mediaItems: ref([]), getMediaItem: vi.fn() }],
    [MODULE_NAMES.ASSET, { addAsset: vi.fn(), registerAssetLifecycleListener: vi.fn() }],
    [
      MODULE_NAMES.DIRECTORY,
      {
        activeTabId: ref<string | null>(null),
        openTabs: ref([]),
        viewMode: ref('grid'),
        sortBy: ref('name'),
        sortOrder: ref('asc'),
        directories: ref(new Map()),
        getAssetIdsInDirectory: vi.fn(() => []),
        getAssetDirectoryId: vi.fn(() => null),
      },
    ],
    [MODULE_NAMES.PLAYBACK, { stop: vi.fn(async () => {}) }],
  ])
  const registry = { get: (name: string) => modules.get(name) } as unknown as ModuleRegistry
  const project = createUnifiedProjectModule(registry)
  modules.set(MODULE_NAMES.PROJECT, project)
  return { project, config, registry, timelineItems }
}

describe('project content load', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    storage.files.clear()
    storage.files.set('projects/p1/timeline.json', JSON.stringify(TIMELINE))
  })

  it.each([
    [
      { timelineStartTime: 0, timelineEndTime: 10, clipStartTime: 0, clipEndTime: 10 },
      'clipStartTime',
    ],
    [{ timelineStartTime: 2, timelineEndTime: 5, duration: 3 }, 'duration'],
    [{ timelineStartTime: 0.5, timelineEndTime: 1 }, '整数帧'],
    [{ timelineStartTime: 0, timelineEndTime: 1.5 }, '整数帧'],
    [{ timelineStartTime: 1 }, '整数帧'],
    [{ timelineStartTime: -1, timelineEndTime: 2 }, '0 <= start < end'],
    [{ timelineStartTime: 1, timelineEndTime: 1 }, '0 <= start < end'],
    [{ timelineStartTime: 2, timelineEndTime: 1 }, '0 <= start < end'],
    [null, '起止帧对象'],
  ] as const)(
    'rejects invalid effect range %j with the id and cause',
    async (timeRange, reason) => {
      const customEffectItems = [{ itemKind: 'custom-effect', id: 'fx_42', timeRange }]
      storage.files.set(
        'projects/p1/timeline.json',
        JSON.stringify({ ...TIMELINE, customEffectItems }),
      )
      await expect(loadProjectTimeline('p1')).rejects.toThrow(new RegExp('fx_42.*' + reason))
    },
  )

  it('retains the last committed timestamp when a config write is cancelled', async () => {
    const { project, config } = createTestModule()
    const controller = new AbortController()
    config.projectId.value = 'p1'
    const previous = config.projectUpdatedAt.value
    const gate = Promise.withResolvers<void>()
    storage.write.mockImplementationOnce(() => gate.promise)
    const save = project.saveCurrentProject({ configChanged: true, signal: controller.signal })
    expect(project.isSaving.value).toBe(true)
    expect(config.projectUpdatedAt.value).toBe(previous)
    controller.abort()
    gate.reject(controller.signal.reason)
    await expect(save).rejects.toBe(controller.signal.reason)
    expect(project.isSaving.value).toBe(false)
    expect(config.projectUpdatedAt.value).toBe(previous)
  })

  it('keeps the newer committed timestamp when saves complete out of order', async () => {
    vi.useFakeTimers()
    const { project, config } = createTestModule()
    config.projectId.value = 'p1'
    const gate = Promise.withResolvers<void>()
    storage.write.mockImplementationOnce(() => gate.promise)
    try {
      const first = project.saveCurrentProject({ configChanged: true })
      vi.advanceTimersByTime(5000)
      const time = new Date().toISOString()
      await project.saveCurrentProject({ configChanged: true })
      expect(project.isSaving.value).toBe(true)
      expect(config.projectUpdatedAt.value).toBe(time)
      gate.resolve()
      await first
      expect(project.isSaving.value).toBe(false)
      expect(config.projectUpdatedAt.value).toBe(time)
    } finally {
      gate.resolve()
      vi.useRealTimers()
    }
  })

  it('keeps clip edits pending during an earlier save and after a failed timeline write', async () => {
    vi.useFakeTimers()
    const { registry, config, timelineItems, project } = createTestModule()
    config.projectId.value = 'p1'
    timelineItems.value = [
      {
        id: 'clip',
        mediaItemId: 'm',
        runtime: { isInitialized: false },
        timeRange: { timelineEndTime: 5 },
      },
    ]
    const autosave = createUnifiedAutoSaveModule(registry, { debounceTime: 10, maxRetries: 0 })
    const disk = () =>
      JSON.parse(storage.files.get('projects/p1/timeline.json')!).timelineItems[0].timeRange
        .timelineEndTime
    try {
      const initial = autosave.manualSave()
      timelineItems.value[0].timeRange.timelineEndTime = 6
      await nextTick()
      expect(await initial).toBe(true)
      expect(disk()).toBe(5)
      expect(autosave.autoSaveState.value.contentChanged).toBe(true)
      storage.write.mockRejectedValueOnce(new Error('Disk full'))
      await vi.advanceTimersByTimeAsync(10)
      expect(autosave.autoSaveState.value.contentChanged).toBe(true)
      expect(project.projectStatus.value).toBe('editor.saveFailed')
      expect(disk()).toBe(5)
      expect(await autosave.manualSave()).toBe(true)
      expect(project.projectStatus.value).toBe('editor.savedAt')
      expect(disk()).toBe(6)
      expect(autosave.autoSaveState.value.contentChanged).toBe(false)
    } finally {
      autosave.destroy()
      vi.useRealTimers()
    }
  })

  it('使用传入的工程 ID 恢复素材，不依赖项目设置是否已写入', async () => {
    const { project, config } = createTestModule()
    // 项目设置尚未预加载：configModule.projectId 仍为空。
    expect(config.projectId.value).toBe('')

    await expect(project.loadProjectContent('p1')).resolves.toBeUndefined()

    expect(persistence.initialize).toHaveBeenCalledWith('p1')
    expect(mediaLoader.loadAssetsFromMeta).toHaveBeenCalledTimes(1)
    expect(mediaLoader.loadAssetsFromMeta).toHaveBeenCalledWith('p1')
  })
})

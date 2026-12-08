import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { MODULE_NAMES, type ModuleRegistry } from '@/core/modules/ModuleRegistry'
import { createUnifiedProjectModule } from '@/core/modules/UnifiedProjectModule'

const storage = vi.hoisted(() => ({ files: new Map<string, string>() }))

const mediaLoader = vi.hoisted(() => ({
  loadAssetsFromMeta: vi.fn(async () => []),
}))

const persistence = vi.hoisted(() => ({
  initialize: vi.fn(async () => {}),
}))

vi.mock('@/core/managers/filesystem/fileSystemService', async () => {
  const { PathResolver } = await import('@/core/filesystem/core/PathResolver')
  const paths = new PathResolver()
  return {
    fileSystemService: {
      paths,
      workspaceKey: 'workspace',
      checkPermission: async () => ({ hasAccess: true }),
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
  useProjectThumbnailService: () => ({ generateProjectThumbnail: vi.fn() }),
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
    projectUpdatedAt: ref('2026-01-01T00:00:00.000Z'),
    videoResolution: ref('1080p'),
    timelineDurationFrames: ref(0),
  }
  const modules = new Map<string, unknown>([
    [MODULE_NAMES.CONFIG, config],
    [MODULE_NAMES.TIMELINE, { timelineItems: ref([]), customEffectItems: ref([]) }],
    [MODULE_NAMES.TRACK, { tracks: ref([]), addTrack: vi.fn() }],
    [MODULE_NAMES.MEDIA_ASSET, { mediaItems: ref([]), getMediaItem: vi.fn() }],
    [MODULE_NAMES.ASSET, { addAsset: vi.fn() }],
    [
      MODULE_NAMES.DIRECTORY,
      {
        activeTabId: ref<string | null>(null),
        openTabs: ref([]),
        directories: ref(new Map()),
        getAssetIdsInDirectory: vi.fn(() => []),
        getAssetDirectoryId: vi.fn(() => null),
      },
    ],
    [MODULE_NAMES.PLAYBACK, { stop: vi.fn(async () => {}) }],
  ])
  const registry = { get: (name: string) => modules.get(name) } as unknown as ModuleRegistry
  return { project: createUnifiedProjectModule(registry), config }
}

describe('project content load', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    storage.files.clear()
    storage.files.set('projects/p1/timeline.json', JSON.stringify(TIMELINE))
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

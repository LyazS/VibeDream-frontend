import { abortable } from '@/core/utils/abortable'
import type { CommitGuard } from '@/core/asset/persistence'
import {
  cleanupTimelineItemBunny,
  setupTimelineItemBunny,
} from '@/core/bunnyUtils/timelineItemSetup'
import { isMediaAsset } from '@/core/asset/types'
import { disposeBunnyObjects } from '@/core/bunnyUtils/BunnyProcessor'
import { RelocateLibraryItemCommand } from './modules/commands/LibraryCommands'
import { assetPersistenceService } from '@/core/asset/persistence'
import { assetRegistry } from '@/core/asset/registryInstance'
import {
  linkedBinding,
  markLinkedMediaReadable,
} from '@/core/datasource/providers/linked-file/LinkedMediaReader'
import type { DisplayItem } from './directory/types'
import type { BunnyObjects, UnifiedMediaItemData } from '@/core/mediaitem/types'
import { defineStore } from 'pinia'
import { createAssetModule } from '@/core/modules/AssetModule'
import { createUnifiedMediaModule } from '@/core/modules/UnifiedMediaModule'
import { createUnifiedTrackModule } from '@/core/modules/UnifiedTrackModule'
import { createUnifiedTimelineModule } from '@/core/modules/UnifiedTimelineModule'
import { createUnifiedProjectModule } from '@/core/modules/UnifiedProjectModule'
import { createUnifiedViewportModule } from '@/core/modules/UnifiedViewportModule'
import { createUnifiedSelectionModule } from '@/core/modules/UnifiedSelectionModule'
import { createUnifiedConfigModule } from '@/core/modules/UnifiedConfigModule'
import { createUnifiedPlaybackModule } from '@/core/modules/UnifiedPlaybackModule'
import { createUnifiedUseNaiveUIModule } from '@/core/modules/UnifiedUseNaiveUIModule'
import { createUnifiedHistoryModule } from '@/core/modules/UnifiedHistoryModule'
import { createUnifiedAutoSaveModule } from '@/core/modules/UnifiedAutoSaveModule'
import { createUnifiedVideoThumbnailModule } from '@/core/modules/UnifiedVideoThumbnailModule'
import { createUnifiedSnapModule } from '@/core/modules/UnifiedSnapModule'
import { createUnifiedUserModule } from '@/core/modules/UnifiedUserModule'
import { createUnifiedDirectoryModule } from '@/core/modules/UnifiedDirectoryModule'
import {
  createUnifiedTextAssetModule,
  type CreateTextAssetRequest,
} from '@/core/modules/UnifiedTextAssetModule'
import { createUnifiedMediaBunnyModule } from '@/core/modules/UnifiedMediaBunnyModule'
import { createUnifiedUIModule } from '@/core/modules/UnifiedUIModule'
import { createUnifiedAgentModule } from '@/core/modules/UnifiedAgentModule'
import {
  createMediaIndexMetadataWritebackRequest,
  createMediaIndexMetadataWritebackResolver,
  createMediaIndexTaskCompleteResolver,
  createMediaIndexTaskSubmitResolver,
  createMusicStructureAnalysisRequest,
  createMusicStructureAnalysisResolver,
  getResourceId,
  createJobRuntime,
  createMediaDecodedResolver,
  createMediaFileAvailableResolver,
  createMediaReadyRequest,
  createMediaReadyResolver,
  createMediaSourceProcessedResolver,
  MEDIA_INDEX_METADATA_WRITEBACK_RESOURCE_TYPE,
  MUSIC_STRUCTURE_ANALYSIS_RESOURCE_TYPE,
  MEDIA_READY_RESOURCE_TYPE,
  createTimelineItemReadyRequest,
  createTimelineItemReadyResolver,
  createVideoSceneSegmentsResolver,
  createVideoSegmentExportsResolver,
  createVideoSegmentOssUploadsResolver,
  persistMediaItem,
  setIndexingMetadata,
  canResumeMediaIndexingFromRemote,
  useJobTaskCenter,
} from '@/core/jobs'
import { ModuleRegistry, MODULE_NAMES } from '@/core/modules/ModuleRegistry'
import { useHistoryOperations } from '@/core/composables/useHistoryOperations'
import { useUnifiedDrag } from '@/core/composables/useUnifiedDrag'
import { revealMediaInLibrary as coordinateMediaReveal } from '@/core/directory/LibraryReveal'
import type { UnifiedMediaIndexMetadata } from '@/core/mediaitem/types'
import { frameToPixel, pixelToFrame } from '@/core/utils/timelineScaleUtils'
import {
  getTimelineItemsByTrack,
  findOverlappingTimelineItems,
} from '@/core/utils/timelineSearchUtils'
import type {
  CustomEffectTimeRange,
  CustomEffectParamDefinition,
  CustomEffectTimelineItemData,
} from '@/core/custom-effects/types'
import {
  CUSTOM_EFFECT_DIRECTORY_TYPE,
  CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES,
} from '@/core/custom-effects/types'
import {
  configureCustomEffectPackageRepository,
  customEffectPackageRepository,
} from '@/core/custom-effects/packageRepository'
import {
  DEFAULT_CUSTOM_EFFECT_PRESET_ID,
  createCustomEffectPresetFiles,
  createCustomEffectPresetImageAssets,
  createCustomEffectPresetBinaryAssets,
  getCustomEffectPreset,
} from '@/core/custom-effects/templates'
import { getCustomEffectParamDefaults } from '@/core/custom-effects/config'
import { getCustomEffectSlotParamKeys } from '@/core/custom-effects/textureSlots'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import {
  createCustomEffectDuplicate,
  createCustomEffectTimelineItem,
} from '@/core/custom-effects/timelineItem'
import { createMediaFileImportService } from '@/core/media-import/MediaFileImportService'
import {
  TEXT_FILE_EXTENSIONS,
  type TextFileExtension,
} from '@/core/text-assets/textFileDefinitions'
import { buildClipSelectionId } from '@/core/types/timelineSelection'

function resolveTextFileExtension(fileName: string): TextFileExtension {
  const lowerName = fileName.toLowerCase()
  const extension = [...TEXT_FILE_EXTENSIONS]
    .sort((left, right) => right.length - left.length)
    .find((candidate) => lowerName.endsWith(candidate))
  if (!extension) throw new Error(`无法识别文本文件扩展名: ${fileName}`)
  return extension
}
export type { TimelineEdgeEditMode } from '@/core/modules/UnifiedConfigModule'

/**
 * 统一视频编辑器存储
 * 基于新的统一类型系统重构的主要状态管理
 *
 * 架构特点：
 * 1. 使用模块注册中心模式管理所有模块依赖
 * 2. 采用"先创建后注册"模式解决循环依赖问题
 * 3. 各模块通过注册中心动态获取依赖
 * 4. 保持模块化设计，各模块职责清晰
 * 5. 提供完整的视频编辑功能支持
 */
export const useUnifiedStore = defineStore('unified', () => {
  // ==================== 模块注册中心初始化 ====================

  // 创建模块注册中心
  const registry = new ModuleRegistry()

  // ==================== 分阶段模块创建和注册 ====================

  // 阶段1: 创建基础模块（无依赖或只有配置依赖）
  const unifiedConfigModule = createUnifiedConfigModule()
  registry.register(MODULE_NAMES.CONFIG, unifiedConfigModule)

  const assetModule = createAssetModule(registry)
  registry.register(MODULE_NAMES.ASSET, assetModule)

  const unifiedMediaModule = createUnifiedMediaModule(registry)
  registry.register(MODULE_NAMES.MEDIA_ASSET, unifiedMediaModule)

  const unifiedPlaybackModule = createUnifiedPlaybackModule(registry)
  registry.register(MODULE_NAMES.PLAYBACK, unifiedPlaybackModule)

  const unifiedTrackModule = createUnifiedTrackModule(registry)
  registry.register(MODULE_NAMES.TRACK, unifiedTrackModule)

  const unifiedUseNaiveUIModule = createUnifiedUseNaiveUIModule()
  registry.register(MODULE_NAMES.USENAIVEUI, unifiedUseNaiveUIModule)

  const unifiedDirectoryModule = createUnifiedDirectoryModule(registry)
  registry.register(MODULE_NAMES.DIRECTORY, unifiedDirectoryModule)

  const unifiedTextAssetModule = createUnifiedTextAssetModule(registry)
  registry.register(MODULE_NAMES.TEXT_ASSET, unifiedTextAssetModule)

  // 自定义效果包直接由虚拟目录树和文本资产组装，无需独立物理包目录。
  configureCustomEffectPackageRepository({
    getDirectory: unifiedDirectoryModule.getDirectory,
    getDirectoryContent: unifiedDirectoryModule.getDirectoryContent,
    getAsset: assetModule.getAsset,
    readPackageFile: async (assetId, signal) => {
      const context = assetPersistenceService.captureContext()
      const asset = assetModule.getAsset(assetId)
      if (!asset) throw new Error(`效果包资产不存在: ${assetId}`)
      if (!assetRegistry.supports(asset, 'package.file')) {
        throw new Error(`效果包清单文件类型不支持: ${asset.name}`)
      }
      if (isMediaAsset(asset)) {
        const ready = await unifiedMediaModule.waitForMediaItemReady(asset.id, signal)
        if (!ready || asset.mediaType !== 'image') {
          throw new Error(`图片素材不可用: ${asset.name}`)
        }
      }
      context.assertActive()
      signal?.throwIfAborted()
      return assetRegistry.readForCapability(asset, 'package.file', { ...context, signal })
    },
  })

  // 阶段2: 创建需要依赖的模块
  const unifiedTimelineModule = createUnifiedTimelineModule(registry)
  registry.register(MODULE_NAMES.TIMELINE, unifiedTimelineModule)

  const unifiedProjectModule = createUnifiedProjectModule(registry)
  registry.register(MODULE_NAMES.PROJECT, unifiedProjectModule)

  const unifiedViewportModule = createUnifiedViewportModule(registry)
  registry.register(MODULE_NAMES.VIEWPORT, unifiedViewportModule)

  const unifiedHistoryModule = createUnifiedHistoryModule(registry)
  registry.register(MODULE_NAMES.HISTORY, unifiedHistoryModule)

  const unifiedSelectionModule = createUnifiedSelectionModule(registry)
  registry.register(MODULE_NAMES.SELECTION, unifiedSelectionModule)

  // 删除效果包目录时同步移除引用该项的效果片段，避免留下悬空引用。
  unifiedDirectoryModule.registerDirectoryDeletedListener((directoryIds) => {
    const deletedDirectoryIds = new Set(directoryIds)
    for (const item of [...unifiedTimelineModule.customEffectItems.value]) {
      if (!deletedDirectoryIds.has(item.effectDirectoryId)) continue
      void unifiedTimelineModule.removeCustomEffectItem(item.id)
    }
  })

  const unifiedAutoSaveModule = createUnifiedAutoSaveModule(registry, {
    enabled: true,
    debounceTime: 2000,
    throttleTime: 30000,
    maxRetries: 3,
  })
  registry.register(MODULE_NAMES.AUTOSAVE, unifiedAutoSaveModule)

  const unifiedVideoThumbnailModule = createUnifiedVideoThumbnailModule(registry)
  registry.register(MODULE_NAMES.VIDEOTHUMBNAIL, unifiedVideoThumbnailModule)

  const unifiedSnapModule = createUnifiedSnapModule(registry)
  registry.register(MODULE_NAMES.SNAP, unifiedSnapModule)

  const unifiedUserModule = createUnifiedUserModule(registry)
  registry.register(MODULE_NAMES.USER, unifiedUserModule)

  // 在 store 装配只读播放状态和引擎回调，播放状态由 Playback 统一更新。
  const unifiedMediaBunnyModule = createUnifiedMediaBunnyModule(
    registry,
    unifiedViewportModule.contentEndTimeFrames,
    {
      currentFrame: unifiedPlaybackModule.currentFrame,
      isPlaying: unifiedPlaybackModule.isPlaying,
      onFrame: unifiedPlaybackModule.onPreviewFrame,
      onEnded: unifiedPlaybackModule.onPreviewEnded,
    },
    ensureMediaReady,
  )
  registry.register(MODULE_NAMES.MEDIABUNNY, unifiedMediaBunnyModule)

  const unifiedUIModule = createUnifiedUIModule(registry)
  registry.register(MODULE_NAMES.UI, unifiedUIModule)
  const unifiedAgentModule = createUnifiedAgentModule(registry)
  registry.register(MODULE_NAMES.AGENT, unifiedAgentModule)

  const jobRuntime = createJobRuntime()
  jobRuntime.registerResolver(createMediaFileAvailableResolver(unifiedMediaModule))
  jobRuntime.registerResolver(createMediaDecodedResolver(unifiedMediaModule))
  jobRuntime.registerResolver(createMediaSourceProcessedResolver(unifiedMediaModule))
  jobRuntime.registerResolver(createMediaReadyResolver(unifiedMediaModule))
  jobRuntime.registerResolver(
    createMusicStructureAnalysisResolver({
      getMediaItem: unifiedMediaModule.getMediaItem,
    }),
  )
  jobRuntime.registerResolver(
    createVideoSceneSegmentsResolver({
      getMediaItem: unifiedMediaModule.getMediaItem,
      ensureMediaReady,
    }),
  )
  jobRuntime.registerResolver(
    createVideoSegmentExportsResolver({
      getMediaItem: unifiedMediaModule.getMediaItem,
      ensureMediaReady,
    }),
  )
  jobRuntime.registerResolver(
    createVideoSegmentOssUploadsResolver({
      getMediaItem: unifiedMediaModule.getMediaItem,
      ensureMediaReady,
    }),
  )
  jobRuntime.registerResolver(
    createMediaIndexTaskSubmitResolver({
      getMediaItem: unifiedMediaModule.getMediaItem,
      ensureMediaReady,
    }),
  )
  jobRuntime.registerResolver(
    createMediaIndexTaskCompleteResolver({
      getMediaItem: unifiedMediaModule.getMediaItem,
      ensureMediaReady,
    }),
  )
  jobRuntime.registerResolver(
    createMediaIndexMetadataWritebackResolver({
      getMediaItem: unifiedMediaModule.getMediaItem,
      ensureMediaReady,
    }),
  )
  jobRuntime.registerResolver(
    createTimelineItemReadyResolver({
      getTimelineItem: unifiedTimelineModule.getTimelineItem,
      getMediaItem: unifiedMediaModule.getMediaItem,
    }),
  )
  const jobTaskCenter = useJobTaskCenter(jobRuntime)

  function ensureMediaReady(mediaId: string, signal?: AbortSignal) {
    return jobRuntime.ensure(createMediaReadyRequest(mediaId), signal)
  }

  async function ensureMediaIndexing(mediaId: string) {
    const mediaItem = unifiedMediaModule.getMediaItem(mediaId)
    if (mediaItem && (mediaItem.mediaType === 'video' || mediaItem.mediaType === 'image')) {
      const indexing = mediaItem.metadata?.indexing
      const hasReusableIndex = (value: UnifiedMediaIndexMetadata | undefined): boolean =>
        (value?.indexStatus === 'completed' || value?.indexStatus === 'partial_failed') &&
        Boolean(value.assetId && value.manifestId && value.indexedAt)
      if (!hasReusableIndex(indexing) && !canResumeMediaIndexingFromRemote(indexing)) {
        setIndexingMetadata(mediaItem, {
          mediaKind: mediaItem.mediaType,
          indexStatus: 'pending',
          indexedAt: undefined,
          taskId: undefined,
          failedSegmentCount: mediaItem.mediaType === 'video' ? 0 : undefined,
          segmentCount:
            mediaItem.mediaType === 'video' && indexing?.mediaKind === 'video'
              ? indexing.segmentCount
              : undefined,
          segmentSummaries: undefined,
          summary: undefined,
        })
        await persistMediaItem(mediaItem)
      }
    }

    return jobRuntime.ensure(createMediaIndexMetadataWritebackRequest(mediaId))
  }
  function cancelMediaIndexing(mediaId: string) {
    return jobRuntime.cancel(getResourceId(MEDIA_INDEX_METADATA_WRITEBACK_RESOURCE_TYPE, mediaId))
  }
  function ensureMusicStructureAnalysis(mediaId: string, force = false) {
    return jobRuntime.ensure(createMusicStructureAnalysisRequest(mediaId, { force }))
  }
  function cancelMusicStructureAnalysis(mediaId: string) {
    return jobRuntime.cancel(getResourceId(MUSIC_STRUCTURE_ANALYSIS_RESOURCE_TYPE, mediaId))
  }
  /** 已落盘的图片换帧。保留引用该资产的片段、裁剪范围和变换。 */
  async function replaceImageRuntime(media: UnifiedMediaItemData, bunny: BunnyObjects) {
    if (unifiedMediaModule.getMediaItem(media.id) !== media) {
      await disposeBunnyObjects(bunny)
      return
    }
    const previous = media.runtime.bunny
    media.runtime.bunny = bunny
    const clips = unifiedTimelineModule.timelineItems.value.filter(
      (item) => item.mediaItemId === media.id && item.mediaType === 'image',
    )
    await Promise.all(
      clips.map(async (item) => {
        if (item.runtime.clipRuntime) await setupTimelineItemBunny(item, media)
        await unifiedVideoThumbnailModule.refreshImageThumbnail(item.id)
      }),
    )
    // 已开始的导出或截帧仍可能引用旧位图，最后一个引用释放后由浏览器回收。
    if (previous?.thumbnailUrl) URL.revokeObjectURL(previous.thumbnailUrl)
  }

  async function reloadLinkedMedia(media: UnifiedMediaItemData, file: File): Promise<void> {
    assetPersistenceService.assertAssetActive(media)
    if (media.source.type !== 'linked-file') return
    const handleId = media.source.record?.handleId
    const ownsReload = () => {
      assetPersistenceService.assertAssetActive(media)
      return linkedBinding(media, handleId)
    }
    const clips = unifiedTimelineModule.timelineItems.value.filter(
      (item) => item.mediaItemId === media.id,
    )
    if (clips.length) {
      await unifiedPlaybackModule.pause()
      if (!ownsReload()) return
    }
    const jobs = [
      createMediaReadyRequest(media.id),
      ...clips.map((clip) => createTimelineItemReadyRequest(clip.id)),
    ]
    await Promise.all(jobs.map((job) => jobRuntime.cancel(getResourceId(job.type, job.key))))
    if (!ownsReload()) return

    // 同步交接文件并摘下旧资源。之后只释放已摘下的对象，按当前绑定重建，不能中途留下 loading 片段。
    unifiedMediaModule.forgetPreparedMediaFile(media.id)
    const closing = clips.map((clip) => {
      const idle = cleanupTimelineItemBunny(clip)
      clip.timelineStatus = 'loading'
      clip.runtime.isInitialized = true
      return idle.catch((error) => console.warn('释放片段解码资源失败', error))
    })
    const runtime = media.runtime.bunny
    delete media.runtime.bunny
    markLinkedMediaReadable(media, file)
    await Promise.all(closing)
    await disposeBunnyObjects(runtime).catch((error) => console.warn('释放素材解码资源失败', error))
    assetPersistenceService.assertAssetActive(media)
    await ensureMediaReady(media.id)
    assetPersistenceService.assertAssetActive(media)
    await Promise.all(clips.map((clip) => ensureTimelineItemResolved(clip.id)))
  }
  function ensureTimelineItemReady(timelineItemId: string) {
    return jobRuntime.ensure(createTimelineItemReadyRequest(timelineItemId))
  }
  function findMediaProcessingTaskView(mediaId: string) {
    const candidateRootIds = [
      getResourceId(MEDIA_READY_RESOURCE_TYPE, mediaId),
      getResourceId(MEDIA_INDEX_METADATA_WRITEBACK_RESOURCE_TYPE, mediaId),
    ]

    return jobTaskCenter.taskViews.value.find(
      (taskView) =>
        candidateRootIds.includes(taskView.rootResourceId) && taskView.actions.canCancel,
    )
  }
  function ensureTimelineItemResolved(timelineItemId: string) {
    const timelineItem = unifiedTimelineModule.getTimelineItem(timelineItemId)
    if (!timelineItem) {
      return Promise.resolve(null)
    }

    if (timelineItem.timelineStatus === 'loading') {
      return ensureTimelineItemReady(timelineItem.id)
    }

    return Promise.resolve(null)
  }
  unifiedProjectModule.setMediaReadyEnsurer(ensureMediaReady)
  unifiedProjectModule.setMediaIndexingEnsurer(ensureMediaIndexing)
  unifiedProjectModule.setTimelineItemResolvedEnsurer(ensureTimelineItemResolved)
  unifiedDirectoryModule.setMediaReadyEnsurer(ensureMediaReady)

  // 创建历史记录操作模块
  const historyOperations = useHistoryOperations(
    unifiedHistoryModule,
    unifiedTimelineModule,
    unifiedMediaModule,
    assetModule,
    unifiedConfigModule,
    unifiedTrackModule,
    unifiedSelectionModule,
    unifiedDirectoryModule,
    ensureTimelineItemResolved,
  )

  async function pasteLibraryItemsWithHistory(targetDirectoryId: string) {
    if (!unifiedDirectoryModule.canPaste(targetDirectoryId)) {
      return {
        success: false,
        successCount: 0,
        failedCount: 0,
        errors: [{ itemId: '', error: '无法粘贴到此位置' }],
      }
    }

    const items = [...unifiedDirectoryModule.clipboardState.value.items]
    try {
      await historyOperations.moveLibraryItemsWithHistory(items, targetDirectoryId)
      unifiedDirectoryModule.clearClipboard()
      return {
        success: true,
        successCount: items.length,
        failedCount: 0,
        errors: [],
      }
    } catch (error) {
      return {
        success: false,
        successCount: 0,
        failedCount: items.length,
        errors: [
          {
            itemId: '',
            error: error instanceof Error ? error.message : '移动项目失败',
          },
        ],
      }
    }
  }

  /** 创建文本文件后由素材库负责选中并显示属性区预览。 */
  async function createTextFile(request: CreateTextAssetRequest) {
    const result = await unifiedTextAssetModule.createTextAsset(request)
    if (result.success) unifiedSelectionModule.selectLibraryAsset(result.asset.id)
    return result
  }

  // 创建统一拖拽管理器（已自动注册所有处理器）
  const dragManager = useUnifiedDrag(
    unifiedDirectoryModule,
    assetModule,
    unifiedTimelineModule,
    unifiedSelectionModule,
    unifiedTrackModule,
    {
      moveLibraryItemsWithHistory: historyOperations.moveLibraryItemsWithHistory,
    },
    {
      getDirectory: unifiedDirectoryModule.getDirectory,
      createItem: createCustomEffectItem,
      moveItem: moveCustomEffectItem,
    },
    {
      getSlotParamKeys: getCustomEffectSlotKeys,
      setParams: historyOperations.setCustomEffectParamsWithHistory,
    },
  )

  /**
   * 从时间线或其他入口定位素材库中的源素材。
   * 不向时间线写入目录信息，始终通过媒体 Meta 的 parentDirectoryId 反查。
   */
  function revealMediaInLibrary(mediaId: string): { success: boolean; error?: string } {
    const result = coordinateMediaReveal(mediaId, {
      getAssetDirectoryId: unifiedDirectoryModule.getAssetDirectoryId,
      getOpenTabs: () => unifiedDirectoryModule.openTabs.value,
      hasActiveTab: () => Boolean(unifiedDirectoryModule.activeTab.value),
      switchTab: unifiedDirectoryModule.switchTab,
      navigateToDir: unifiedDirectoryModule.navigateToDir,
      openTab: unifiedDirectoryModule.openTab,
      setMediaSection: () => unifiedUIModule.setLibrarySection('media'),
      // 素材选择模型会按既有规则清除时间线选择，并切换右侧属性面板内容。
      selectAsset: unifiedSelectionModule.selectLibraryAsset,
      requestScrollAndHighlight: unifiedUIModule.requestLibraryAssetReveal,
    })

    return result.success ? { success: true } : { success: false, error: '未找到素材或所属文件夹' }
  }

  // ==================== 自定义效果 ====================

  async function createCustomEffect(
    name: string,
    parentDirectoryId: string,
    presetId: string = DEFAULT_CUSTOM_EFFECT_PRESET_ID,
    guard?: CommitGuard,
  ): Promise<
    { success: true; directoryId: string } | { success: false; error: string; code?: string }
  > {
    const preset = getCustomEffectPreset(presetId)
    if (!preset) {
      return { success: false, error: `未知效果预设: ${presetId}`, code: 'invalid_preset' }
    }
    if (!unifiedConfigModule.projectId.value) {
      return { success: false, error: '当前没有可用的工程' }
    }
    const visitedAncestors = new Set<string>()
    let ancestorId: string | null = parentDirectoryId
    while (ancestorId && !visitedAncestors.has(ancestorId)) {
      visitedAncestors.add(ancestorId)
      const ancestor = unifiedDirectoryModule.getDirectory(ancestorId)
      if (!ancestor) break
      if (ancestor.type === CUSTOM_EFFECT_DIRECTORY_TYPE) {
        return {
          success: false,
          error: '不能在自定义效果包内部再创建效果包',
          code: 'invalid_parent',
        }
      }
      ancestorId = ancestor.parentId
    }

    const context = assetPersistenceService.captureContext()
    const createdDirectories = new Map<
      string,
      ReturnType<typeof unifiedDirectoryModule.getDirectory>
    >()
    const createdAssets = new Map<
      string,
      { asset: ReturnType<typeof assetModule.getAsset>; parent: string; version: string }
    >()
    const remember = (item: { id: string; parentDirectoryId: string; updatedAt: string }) => {
      createdAssets.set(item.id, {
        asset: assetModule.getAsset(item.id),
        parent: item.parentDirectoryId,
        version: item.updatedAt,
      })
    }
    const check = () => {
      guard?.signal?.throwIfAborted()
      context.assertActive()
      guard?.beforeCommit?.()
      for (const [id, dir] of createdDirectories)
        if (!dir || unifiedDirectoryModule.getDirectory(id) !== dir)
          throw new Error('效果包目录已变化')
    }
    check()
    const result = unifiedDirectoryModule.createDirectory(name, parentDirectoryId, {
      type: CUSTOM_EFFECT_DIRECTORY_TYPE,
    })
    if (!result.success) {
      return { success: false, error: result.error, code: result.code }
    }

    const rootDirectoryId = result.directory.id
    createdDirectories.set(rootDirectoryId, unifiedDirectoryModule.getDirectory(rootDirectoryId))
    try {
      const directoryIds = new Map<string, string>([['', rootDirectoryId]])
      const ensureDirectory = (relativePath: string): string => {
        const cached = directoryIds.get(relativePath)
        if (cached) return cached

        const segments = relativePath.split('/')
        const segment = segments.pop()
        if (!segment) throw new Error(`效果包目录路径无效: ${relativePath}`)
        const parentId = ensureDirectory(segments.join('/'))
        const created = unifiedDirectoryModule.createDirectory(segment, parentId)
        if (!created.success) throw new Error(created.error)
        createdDirectories.set(
          created.directory.id,
          unifiedDirectoryModule.getDirectory(created.directory.id),
        )
        directoryIds.set(relativePath, created.directory.id)
        return created.directory.id
      }

      for (const [relativePath, content] of Object.entries(createCustomEffectPresetFiles(preset))) {
        check()
        const slashIndex = relativePath.lastIndexOf('/')
        const relativeDirectory = slashIndex >= 0 ? relativePath.slice(0, slashIndex) : ''
        const fileName = relativePath.slice(slashIndex + 1)
        const created = await unifiedTextAssetModule.createTextAsset({
          signal: guard?.signal,
          beforeCommit: check,
          name: fileName,
          ext: resolveTextFileExtension(fileName),
          parentDirectoryId: ensureDirectory(relativeDirectory),
          content,
        })
        if (!created.success) throw new Error(created.error)
        remember(created.asset)
      }

      const imageAssets = createCustomEffectPresetImageAssets(preset)
      if (imageAssets.length > 0) {
        const mediaImporter = createMediaFileImportService({
          get projectId() {
            return unifiedConfigModule.projectId.value
          },
          get directories() {
            return unifiedDirectoryModule.directories.value
          },
          getDirectory: unifiedDirectoryModule.getDirectory,
          getSiblingItemNames: unifiedDirectoryModule.getSiblingItemNames,
          addAsset: assetModule.addAsset,
          getMediaItem: unifiedMediaModule.getMediaItem,
          removeAssetInLock: assetModule.removeAssetInLock,
          ensureMediaReady,
        })

        for (const imageAsset of imageAssets) {
          check()
          const slashIndex = imageAsset.path.lastIndexOf('/')
          const relativeDirectory = slashIndex >= 0 ? imageAsset.path.slice(0, slashIndex) : ''
          const fileName = imageAsset.path.slice(slashIndex + 1)
          const file = new File([imageAsset.bytes as BlobPart], fileName, {
            type: imageAsset.mimeType,
          })
          await mediaImporter.importFile(file, ensureDirectory(relativeDirectory), {
            waitUntilReady: true,
            signal: guard?.signal,
            onRegistered: remember,
            beforeCommit: check,
            nameConflict: 'error',
          })
        }
      }

      const binaryAssets = createCustomEffectPresetBinaryAssets(preset)
      for (const binaryAsset of binaryAssets) {
        check()
        const slashIndex = binaryAsset.path.lastIndexOf('/')
        const relativeDirectory = slashIndex >= 0 ? binaryAsset.path.slice(0, slashIndex) : ''
        const fileName = binaryAsset.path.slice(slashIndex + 1)
        const file = new File([binaryAsset.bytes as BlobPart], fileName, {
          type: binaryAsset.mimeType,
        })
        remember(
          await assetPersistenceService.importFile({
            signal: guard?.signal,
            beforeCommit: check,
            nameConflict: 'error',
            file,
            targetDirectoryId: ensureDirectory(relativeDirectory),
          }),
        )
      }
      // 初始化完成后立即按目录树组装一次，提前暴露配置或资产问题。
      check()
      await abortable(
        customEffectPackageRepository.readPackage(rootDirectoryId, guard?.signal),
        guard?.signal,
      )
      check()
      unifiedSelectionModule.selectLibraryAsset(rootDirectoryId)
      return { success: true, directoryId: rootDirectoryId }
    } catch (error) {
      // 不递归删除目录中途新增的文件。清理时独立核对工程、原对象和版本。
      for (const [id, { asset, parent, version }] of createdAssets) {
        const owned = () => {
          context.assertActive()
          if (
            !asset ||
            assetModule.getAsset(id) !== asset ||
            asset.parentDirectoryId !== parent ||
            asset.updatedAt !== version ||
            unifiedDirectoryModule.getDirectory(parent) !== createdDirectories.get(parent)
          )
            throw new Error('效果包文件已变化，跳过清理')
        }
        try {
          owned()
          await assetModule.removeAsset(id, { beforeCommit: owned })
        } catch (cleanupError) {
          console.warn('[custom-effect] 清理文件失败', cleanupError)
        }
      }
      for (const [id, dir] of [...createdDirectories].reverse()) {
        try {
          context.assertActive()
          if (dir && unifiedDirectoryModule.getDirectory(id) === dir)
            unifiedDirectoryModule.removeEmptyDirectory(id)
        } catch (cleanupError) {
          console.warn('[custom-effect] 清理目录失败', cleanupError)
        }
      }
      guard?.signal?.throwIfAborted()
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async function createCustomEffectItem(
    effectDirectoryId: string,
    trackId: string,
    startFrame: number,
    durationFrames: number = CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES,
    beforeCommit?: () => void,
    signal?: AbortSignal,
  ): Promise<CustomEffectTimelineItemData> {
    const directory = unifiedDirectoryModule.getDirectory(effectDirectoryId)
    if (!directory || directory.type !== CUSTOM_EFFECT_DIRECTORY_TYPE) {
      throw new Error('目标目录不是 custom-effect 效果包')
    }
    const track = unifiedTrackModule.getTrack(trackId)
    if (!track || track.type !== 'effect') {
      throw new Error('自定义效果只能创建在 effect 轨道')
    }

    signal?.throwIfAborted()
    const effectPackage = await abortable(
      customEffectPackageRepository.readPackage(effectDirectoryId, signal),
      signal,
    )

    const item = createCustomEffectTimelineItem({
      effectDirectoryId,
      trackId,
      startFrame,
      durationFrames,
      effectParams: getCustomEffectParamDefaults(effectPackage.config.params),
    })
    beforeCommit?.()
    await historyOperations.addCustomEffectItemWithHistory(item)
    unifiedSelectionModule.selectTimelineSelections([buildClipSelectionId(item.id)], 'replace')
    return item
  }

  function getCustomEffectItem(itemId: string): CustomEffectTimelineItemData | undefined {
    return unifiedTimelineModule.getCustomEffectItem(itemId)
  }

  function getCustomEffectItemsByTrack(trackId: string): CustomEffectTimelineItemData[] {
    return unifiedTimelineModule.getCustomEffectItemsByTrack(trackId)
  }

  async function moveCustomEffectItem(
    itemId: string,
    startFrame: number,
    trackId?: string,
  ): Promise<void> {
    await historyOperations.moveCustomEffectItemWithHistory(itemId, startFrame, trackId)
  }

  async function resizeCustomEffectItem(
    itemId: string,
    range: CustomEffectTimeRange,
  ): Promise<void> {
    await historyOperations.resizeCustomEffectItemWithHistory(itemId, range)
  }

  async function duplicateCustomEffectItem(
    itemId: string,
  ): Promise<CustomEffectTimelineItemData | null> {
    const item = unifiedTimelineModule.getCustomEffectItem(itemId)
    if (!item) return null

    return pasteCustomEffectItem(item, item.trackId, item.timeRange.timelineEndTime)
  }

  async function pasteCustomEffectItem(
    snapshot: CustomEffectTimelineItemData,
    trackId: string,
    startFrame: number,
  ): Promise<CustomEffectTimelineItemData> {
    if (unifiedTrackModule.getTrack(trackId)?.type !== 'effect') {
      throw new Error('自定义效果只能粘贴到 effect 轨道')
    }
    const duplicate = createCustomEffectDuplicate(snapshot, startFrame)
    duplicate.trackId = trackId
    await historyOperations.addCustomEffectItemWithHistory(duplicate)
    unifiedSelectionModule.selectTimelineSelections([buildClipSelectionId(duplicate.id)], 'replace')
    return duplicate
  }

  async function removeCustomEffectItem(itemId: string): Promise<void> {
    await historyOperations.removeCustomEffectItemWithHistory(itemId)
  }

  async function setCustomEffectParams(
    itemId: string,
    params: Record<string, unknown>,
    beforeParams?: Record<string, unknown>,
  ): Promise<void> {
    await historyOperations.setCustomEffectParamsWithHistory(itemId, params, beforeParams)
  }

  function previewCustomEffectParams(itemId: string, params: Record<string, unknown>): void {
    unifiedTimelineModule.setCustomEffectItemParams(itemId, params)
  }
  async function getCustomEffectParamDefinitions(
    effectDirectoryId: string,
    signal?: AbortSignal,
  ): Promise<Record<string, CustomEffectParamDefinition>> {
    const config = await customEffectPackageRepository.readConfig(effectDirectoryId, signal)
    return config.params ?? {}
  }

  /**
   * 效果项 config.json 中声明为 `texture` 的参数名。
   *
   * 编译链路已经把结果写进 `runtime.slotParamKeys`，优先直接读；只有还没编译过
   * （例如刚打开工程、项尚未渲染）时才回读 config.json 兜底。
   */
  async function getCustomEffectSlotKeys(
    effectItem: CustomEffectTimelineItemData,
  ): Promise<readonly string[]> {
    if (effectItem.runtime.slotParamKeys) return effectItem.runtime.slotParamKeys
    const config = await customEffectPackageRepository.readConfig(effectItem.effectDirectoryId)
    return getCustomEffectSlotParamKeys(config.params)
  }

  /**
   * 从时间轴拖拽视频/图片片段时，保持已展开的纹理槽位，直到拖拽结束。
   *
   * 片段拖拽会在 dragstart 里先更新选中项，属性区因此会切走并卸载槽位，
   * drop 事件也就到不了槽位。这里在拖拽开始前判断并跳过选择更新。
   */
  function shouldPinDropTargetPanel(draggedItemId: string): boolean {
    const dragged = unifiedTimelineModule.getTimelineItem(draggedItemId)
    if (!dragged) return false
    if (
      !TimelineItemQueries.isVideoTimelineItem(dragged) &&
      !TimelineItemQueries.isImageTimelineItem(dragged)
    ) {
      return false
    }

    const selectedId = unifiedSelectionModule.selectedClipTimelineItemId.value
    if (!selectedId || selectedId === draggedItemId) return false
    const effectItem = unifiedTimelineModule.getCustomEffectItem(selectedId)
    if (!effectItem) return false

    const slotParamKeys = effectItem.runtime.slotParamKeys
    // 尚未编译时无法确认是否声明了槽位，先按钉住处理，避免面板被切走。
    if (!slotParamKeys) return true
    return slotParamKeys.length > 0
  }
  return {
    agentReady: unifiedAgentModule.ready,
    agentRunning: unifiedAgentModule.running,
    agentBusy: unifiedAgentModule.busy,
    agentActiveSessionId: unifiedAgentModule.activeSessionId,
    agentSessionHistory: unifiedAgentModule.sessionHistory,
    agentHistoryLoading: unifiedAgentModule.historyLoading,
    agentStorageError: unifiedAgentModule.storageError,
    agentSessionId: unifiedAgentModule.currentSessionId,
    agentMessages: unifiedAgentModule.currentMessages,
    agentModelCall: unifiedAgentModule.latestModelCall,
    agentCallStats: unifiedAgentModule.callStats,
    agentUsage: unifiedAgentModule.usage,
    agentContextUsage: unifiedAgentModule.contextUsage,
    agentJsMemory: unifiedAgentModule.jsMemory,
    agentToolExecutions: unifiedAgentModule.toolExecutions,
    agentToolResults: unifiedAgentModule.toolResults,
    agentPendingInteraction: unifiedAgentModule.pendingInteraction,
    answerAgentQuestion: unifiedAgentModule.answerQuestion,
    agentConnection: unifiedAgentModule.connection,
    addAgentDraftDoodle: unifiedAgentModule.addDraftDoodle,
    sendAgentMessage: unifiedAgentModule.send,
    agentDraft: unifiedAgentModule.draft,
    agentDraftSubmitting: unifiedAgentModule.draftSubmitting,
    agentDraftEditable: unifiedAgentModule.draftEditable,
    agentDraftSendable: unifiedAgentModule.draftSendable,
    setAgentDraftText: unifiedAgentModule.setDraftText,
    addAgentDraftImages: unifiedAgentModule.addDraftImages,
    removeAgentDraftImage: unifiedAgentModule.removeDraftImage,
    retryAgentDraftImage: unifiedAgentModule.retryDraftImage,
    clearAgentDraft: unifiedAgentModule.clearDraft,
    sendAgentDraft: unifiedAgentModule.sendDraft,
    agentQueueMode: unifiedAgentModule.queueMode,
    toggleAgentQueueMode: unifiedAgentModule.toggleQueueMode,
    agentQueuedMessages: unifiedAgentModule.queuedMessages,
    withdrawAgentQueued: unifiedAgentModule.withdrawQueued,
    getAgentImage: unifiedAgentModule.getImage,
    stopAgent: unifiedAgentModule.stop,
    newAgentChat: unifiedAgentModule.newChat,
    selectAgentSession: unifiedAgentModule.selectSession,
    deleteAgentSession: unifiedAgentModule.deleteSession,
    leaveAgentProject: unifiedAgentModule.leaveProject,
    // ==================== 历史记录包装方法导出 ====================

    // 时间轴项目历史记录方法
    addTimelineItemWithHistory: historyOperations.addTimelineItemWithHistory,
    removeTimelineItemWithHistory: historyOperations.removeTimelineItemWithHistory,
    moveTimelineItemWithHistory: historyOperations.moveTimelineItemWithHistory,
    updatePlaybackRateWithHistory: historyOperations.updatePlaybackRateWithHistory,
    splitTimelineItemAtTimeWithHistory: historyOperations.splitTimelineItemAtTimeWithHistory,
    toggleTimelineItemMarkerWithHistory: historyOperations.toggleTimelineItemMarkerWithHistory,
    clearTimelineItemMarkersWithHistory: historyOperations.clearTimelineItemMarkersWithHistory,
    updateAIMarksWithHistory: historyOperations.updateAIMarksWithHistory,
    setAIMarksModeWithHistory: historyOperations.setAIMarksModeWithHistory,
    clearAIMarksWithHistory: historyOperations.clearAIMarksWithHistory,
    setTimelineAnchorSourceWithHistory: historyOperations.setTimelineAnchorSourceWithHistory,
    setMusicStructureOverlayVisibleWithHistory:
      historyOperations.setMusicStructureOverlayVisibleWithHistory,
    duplicateTimelineItemWithHistory: historyOperations.duplicateTimelineItemWithHistory,
    resizeTimelineItemWithHistory: historyOperations.resizeTimelineItemWithHistory,
    trimTimelineItemWithHistory: historyOperations.trimTimelineItemWithHistory,
    // 轨道历史记录方法
    addTrackWithHistory: historyOperations.addTrackWithHistory,
    removeTrackWithHistory: historyOperations.removeTrackWithHistory,
    renameTrackWithHistory: historyOperations.renameTrackWithHistory,
    moveTrackWithHistory: historyOperations.moveTrackWithHistory,
    autoArrangeTrackWithHistory: historyOperations.autoArrangeTrackWithHistory,
    toggleTrackVisibilityWithHistory: historyOperations.toggleTrackVisibilityWithHistory,
    toggleTrackMuteWithHistory: historyOperations.toggleTrackMuteWithHistory,
    selectTimelineSelectionsWithHistory: historyOperations.selectTimelineSelectionsWithHistory,
    updateClipPropertiesWithHistory: historyOperations.updateClipPropertiesWithHistory,
    // 素材库历史记录方法
    createDirectoryWithHistory: historyOperations.createDirectoryWithHistory,
    renameDirectoryWithHistory: historyOperations.renameDirectoryWithHistory,
    deleteEmptyDirectoryWithHistory: historyOperations.deleteEmptyDirectoryWithHistory,
    relocateItemWithHistory: (
      item: DisplayItem,
      from: { parentId: string; name: string },
      to: { parentId: string; name: string },
      check: () => void,
      signal?: AbortSignal,
    ) =>
      unifiedHistoryModule.executeCommand(
        new RelocateLibraryItemCommand(
          item,
          from,
          to,
          unifiedDirectoryModule.relocateItem,
          check,
          signal,
        ),
      ),
    renameAssetWithHistory: historyOperations.renameAssetWithHistory,
    deleteTextAssetWithHistory: historyOperations.deleteTextAssetWithHistory,
    moveLibraryItemsWithHistory: historyOperations.moveLibraryItemsWithHistory,

    // ==================== 统一资产模块状态和方法 ====================

    assets: assetModule.assets,
    addAsset: assetModule.addAsset,
    removeAsset: assetModule.removeAsset,
    removeAssetInLock: assetModule.removeAssetInLock,
    getAsset: assetModule.getAsset,
    getAllAssets: assetModule.getAllAssets,
    getAssetsByFamily: assetModule.getAssetsByFamily,
    updateAssetName: assetModule.updateAssetName,
    renameAsset: assetModule.renameAsset,

    // ==================== 媒体资产模块状态和方法 ====================

    mediaItems: unifiedMediaModule.mediaItems,
    jobRuntime,
    jobTaskViews: jobTaskCenter.taskViews,
    cancelJobTask: jobTaskCenter.cancelTask,
    findMediaProcessingTaskView,
    ensureMediaReady,
    reloadLinkedMedia,
    replaceImageRuntime,
    ensureMusicStructureAnalysis,
    ensureMediaIndexing,
    cancelMediaIndexing,
    cancelMusicStructureAnalysis,
    ensureTimelineItemReady,
    ensureTimelineItemResolved,

    getMediaItem: unifiedMediaModule.getMediaItem,
    updateMediaItemMetadata: unifiedMediaModule.updateMediaItemMetadata,
    getAllMediaItems: unifiedMediaModule.getAllMediaItems,
    getTextAsset: unifiedTextAssetModule.getTextAsset,
    createTextFile,
    ensureTextContent: unifiedTextAssetModule.ensureTextContent,
    saveTextContent: unifiedTextAssetModule.saveTextContent,
    captureLibraryContext: () => assetPersistenceService.captureContext(),

    // 分辨率管理方法
    getVideoOriginalResolution: unifiedMediaModule.getVideoOriginalResolution,
    getImageOriginalResolution: unifiedMediaModule.getImageOriginalResolution,

    // 异步等待方法
    waitForMediaItemReady: unifiedMediaModule.waitForMediaItemReady,

    // 便捷查询方法
    getReadyMediaItems: unifiedMediaModule.getReadyMediaItems,
    getProcessingMediaItems: unifiedMediaModule.getProcessingMediaItems,
    getErrorMediaItems: unifiedMediaModule.getErrorMediaItems,
    getMediaItemsBySourceType: unifiedMediaModule.getMediaItemsBySourceType,
    getMediaItemsStats: unifiedMediaModule.getMediaItemsStats,

    // 工厂函数和查询函数
    createUnifiedMediaItemData: unifiedMediaModule.createUnifiedMediaItemData,
    MediaItemQueries: unifiedMediaModule.MediaItemQueries,
    UnifiedMediaItemActions: unifiedMediaModule.UnifiedMediaItemActions,

    // ==================== 统一轨道模块状态和方法 ====================

    // 轨道状态
    tracks: unifiedTrackModule.tracks,

    // 轨道管理方法
    addTrack: unifiedTrackModule.addTrack,
    removeTrack: unifiedTrackModule.removeTrack,
    renameTrack: unifiedTrackModule.renameTrack,
    moveTrack: unifiedTrackModule.moveTrack,
    getTrack: unifiedTrackModule.getTrack,
    setTrackHeight: unifiedTrackModule.setTrackHeight,
    toggleTrackVisibility: unifiedTrackModule.toggleTrackVisibility,
    toggleTrackMute: unifiedTrackModule.toggleTrackMute,
    getTracksSummary: unifiedTrackModule.getTracksSummary,
    resetTracksToDefaults: unifiedTrackModule.resetTracksToDefaults,

    // 轨道恢复方法
    restoreTracks: unifiedTrackModule.restoreTracks,

    // ==================== 统一时间轴模块状态和方法 ====================

    // 时间轴项目状态
    timelineItems: unifiedTimelineModule.timelineItems,

    // 时间轴项目管理方法
    addTimelineItem: unifiedTimelineModule.addTimelineItem,
    removeTimelineItem: unifiedTimelineModule.removeTimelineItem,
    getTimelineItem: unifiedTimelineModule.getTimelineItem,
    getReadyTimelineItem: unifiedTimelineModule.getReadyTimelineItem,
    updateTimelineItemPosition: unifiedTimelineModule.updateTimelineItemPosition,
    setTimelineItemTimeRangeForCmd: unifiedTimelineModule.setTimelineItemTimeRangeForCmd,

    // 自定义效果项
    customEffectItems: unifiedTimelineModule.customEffectItems,
    createCustomEffect,
    createCustomEffectItem,
    getCustomEffectItem,
    getCustomEffectItemsByTrack,
    moveCustomEffectItem,
    resizeCustomEffectItem,
    duplicateCustomEffectItem,
    pasteCustomEffectItem,
    removeCustomEffectItem,
    setCustomEffectParams,
    previewCustomEffectParams,
    getCustomEffectParamDefinitions,
    getCustomEffectSlotKeys,
    shouldPinDropTargetPanel,
    recompileCustomEffectPackage: unifiedMediaBunnyModule.recompileCustomEffectPackage,

    // ==================== 统一项目模块状态和方法 ====================

    // 项目状态
    projectStatus: unifiedProjectModule.projectStatus,
    isProjectSaving: unifiedProjectModule.isSaving,
    isProjectLoading: unifiedProjectModule.isLoading,

    // 项目加载进度状态
    projectLoadingProgress: unifiedProjectModule.loadingProgress,
    projectLoadingStage: unifiedProjectModule.loadingStage,
    projectLoadingDetails: unifiedProjectModule.loadingDetails,
    showProjectLoadingProgress: unifiedProjectModule.showLoadingProgress,
    isProjectSettingsReady: unifiedProjectModule.isProjectSettingsReady,
    isProjectTimelineReady: unifiedProjectModule.isProjectTimelineReady,

    // 项目管理方法
    saveCurrentProject: unifiedProjectModule.saveCurrentProject,
    preloadProjectSettings: unifiedProjectModule.preloadProjectSettings,
    loadProjectContent: unifiedProjectModule.loadProjectContent,
    clearCurrentProject: unifiedProjectModule.clearCurrentProject,
    getProjectSummary: unifiedProjectModule.getProjectSummary,

    // 项目加载进度控制
    updateLoadingProgress: unifiedProjectModule.updateLoadingProgress,
    resetLoadingState: unifiedProjectModule.resetLoadingState,

    // ==================== 播放控制模块状态和方法 ====================

    // 播放控制状态
    currentFrame: unifiedPlaybackModule.currentFrame,
    isPlaying: unifiedPlaybackModule.isPlaying,
    playbackRate: unifiedPlaybackModule.playbackRate,

    // 计算属性
    formattedCurrentTime: unifiedPlaybackModule.formattedCurrentTime,
    playbackRateText: unifiedPlaybackModule.playbackRateText,

    // 帧数控制方法
    seekToFrame: unifiedPlaybackModule.seekToFrame,

    // 播放控制方法
    play: unifiedPlaybackModule.play,
    pause: unifiedPlaybackModule.pause,
    togglePlayPause: unifiedPlaybackModule.togglePlayPause,
    stop: unifiedPlaybackModule.stop,
    setPlaybackRate: unifiedPlaybackModule.setPlaybackRate,
    resetPlaybackRate: unifiedPlaybackModule.resetPlaybackRate,
    resetPlaybackToDefaults: unifiedPlaybackModule.resetToDefaults,

    // ==================== 配置模块状态和方法 ====================

    // 配置
    projectId: unifiedConfigModule.projectId,
    projectName: unifiedConfigModule.projectName,
    projectDescription: unifiedConfigModule.projectDescription,
    projectCreatedAt: unifiedConfigModule.projectCreatedAt,
    projectUpdatedAt: unifiedConfigModule.projectUpdatedAt,
    projectVersion: unifiedConfigModule.projectVersion,
    projectThumbnail: unifiedConfigModule.projectThumbnail,

    // 配置状态
    videoResolution: unifiedConfigModule.videoResolution,
    timelineDurationFrames: unifiedConfigModule.timelineDurationFrames,
    timelineEdgeEditMode: unifiedConfigModule.timelineEdgeEditMode,

    // 配置管理方法
    setVideoResolution: unifiedConfigModule.setVideoResolution,
    setTimelineEdgeEditMode: unifiedConfigModule.setTimelineEdgeEditMode,
    resetConfigToDefaults: unifiedConfigModule.resetToDefaults,
    restoreFromProjectSettings: unifiedConfigModule.restoreFromProjectSettings,

    // ==================== MediaBunny模块状态和方法 ====================

    // MediaBunny状态
    isMediaBunnyReady: unifiedMediaBunnyModule.isMediaBunnyReady,
    mediaBunnyError: unifiedMediaBunnyModule.mediaBunnyError,

    // MediaBunny画布管理
    setMediaBunnyCanvas: unifiedMediaBunnyModule.setCanvas,
    async destroyMediaBunny() {
      await unifiedPlaybackModule.pause()
      await unifiedMediaBunnyModule.destroy()
    },

    // MediaBunny截帧功能
    createTimelineFrameCaptureSession: unifiedMediaBunnyModule.createFrameCaptureSession,
    copyPreviewFrame: unifiedMediaBunnyModule.copyPreviewFrame,
    captureTimelineFrame: unifiedMediaBunnyModule.captureTimelineFrame,
    captureTimelineFrames: unifiedMediaBunnyModule.captureTimelineFrames,
    captureCanvasFrame: unifiedMediaBunnyModule.captureCanvasFrame,

    // MediaBunny工具方法
    isMediaBunnyAvailable: unifiedMediaBunnyModule.isMediaBunnyAvailable,

    // ==================== 统一视口模块状态和方法 ====================

    // 视口状态
    TimelineContainerWidth: unifiedViewportModule.TimelineContainerWidth,
    zoomLevel: unifiedViewportModule.zoomLevel,
    scrollOffset: unifiedViewportModule.scrollOffset,

    // 视口计算属性
    totalDurationFrames: unifiedViewportModule.totalDurationFrames,
    minZoomLevel: unifiedViewportModule.minZoomLevel,
    visibleDurationFrames: unifiedViewportModule.visibleDurationFrames,
    maxVisibleDurationFrames: unifiedViewportModule.maxVisibleDurationFrames,
    contentEndTimeFrames: unifiedViewportModule.contentEndTimeFrames,
    TimelineContentWidth: unifiedViewportModule.TimelineContentWidth,

    // 视口管理方法
    getMaxZoomLevelForTimeline: unifiedViewportModule.getMaxZoomLevelForTimeline,
    getMaxScrollOffsetForTimeline: unifiedViewportModule.getMaxScrollOffsetForTimeline,
    setZoomLevel: unifiedViewportModule.setZoomLevel,
    setScrollOffset: unifiedViewportModule.setScrollOffset,
    setContainerWidth: unifiedViewportModule.setContainerWidth,
    zoomIn: unifiedViewportModule.zoomIn,
    zoomOut: unifiedViewportModule.zoomOut,
    scrollLeft: unifiedViewportModule.scrollLeft,
    scrollRight: unifiedViewportModule.scrollRight,
    scrollToFrame: unifiedViewportModule.scrollToFrame,
    resetViewport: unifiedViewportModule.resetViewport,
    getViewportSummary: unifiedViewportModule.getViewportSummary,

    // ==================== 通知模块状态和方法 ====================

    // 便捷通知方法
    messageSuccess: unifiedUseNaiveUIModule.messageSuccess,
    messageError: unifiedUseNaiveUIModule.messageError,
    messageWarning: unifiedUseNaiveUIModule.messageWarning,
    messageInfo: unifiedUseNaiveUIModule.messageInfo,

    // 便捷对话框方法
    dialogSuccess: unifiedUseNaiveUIModule.dialogSuccess,
    dialogError: unifiedUseNaiveUIModule.dialogError,
    dialogWarning: unifiedUseNaiveUIModule.dialogWarning,
    dialogInfo: unifiedUseNaiveUIModule.dialogInfo,

    // 便捷模态框方法
    createModal: unifiedUseNaiveUIModule.createModal,
    destroyAllModals: unifiedUseNaiveUIModule.destroyAllModals,

    // 加载弹窗方法
    createLoading: unifiedUseNaiveUIModule.createLoading,

    // 系统通知方法
    notifySystem: unifiedUseNaiveUIModule.notifySystem,

    initApi: unifiedUseNaiveUIModule.initApi,

    // ==================== 历史模块状态和方法 ====================

    // 历史状态
    canUndo: unifiedHistoryModule.canUndo,
    canRedo: unifiedHistoryModule.canRedo,

    // 历史操作方法
    undo: unifiedHistoryModule.undo,
    redo: unifiedHistoryModule.redo,
    clearHistory: unifiedHistoryModule.clear,
    getHistorySummary: unifiedHistoryModule.getHistorySummary,
    getCommand: unifiedHistoryModule.getCommand,
    startBatch: unifiedHistoryModule.startBatch,
    executeBatchCommand: unifiedHistoryModule.executeBatchCommand,

    // ==================== 统一选择模块状态和方法 ====================
    selectedLibraryAssetIds: unifiedSelectionModule.selectedLibraryAssetIds,
    selectedLibraryAssetId: unifiedSelectionModule.selectedLibraryAssetId,
    hasLibraryAssetSelection: unifiedSelectionModule.hasLibraryAssetSelection,
    isLibraryAssetMultiSelectMode: unifiedSelectionModule.isLibraryAssetMultiSelectMode,
    selectLibraryAssets: unifiedSelectionModule.selectLibraryAssets,
    selectLibraryAsset: unifiedSelectionModule.selectLibraryAsset,
    isLibraryAssetSelected: unifiedSelectionModule.isLibraryAssetSelected,
    clearLibraryAssetSelection: unifiedSelectionModule.clearLibraryAssetSelection,

    // 选择状态
    selectedTimelineSelectionId: unifiedSelectionModule.selectedTimelineSelectionId,
    selectedTimelineSelectionIds: unifiedSelectionModule.selectedTimelineSelectionIds,
    isTimelineSelectionMultiSelectMode: unifiedSelectionModule.isTimelineSelectionMultiSelectMode,
    hasSelection: unifiedSelectionModule.hasSelection,
    selectedClipTimelineItemId: unifiedSelectionModule.selectedClipTimelineItemId,
    selectedClipTimelineItemIds: unifiedSelectionModule.selectedClipTimelineItemIds,

    // 统一选择API
    selectTimelineSelections: unifiedSelectionModule.selectTimelineSelections,
    selectTimelineSelection: unifiedSelectionModule.selectTimelineSelection,
    clearTimelineSelection: unifiedSelectionModule.clearTimelineSelection,
    clearAllSelections: unifiedSelectionModule.clearAllSelections,
    isTimelineSelectionSelected: unifiedSelectionModule.isTimelineSelectionSelected,
    clearSelectionsForTimelineItem: unifiedSelectionModule.clearSelectionsForTimelineItem,
    getSelectedClipTimelineItem: unifiedSelectionModule.getSelectedClipTimelineItem,
    getSelectionSummary: unifiedSelectionModule.getSelectionSummary,
    resetSelectionToDefaults: unifiedSelectionModule.resetToDefaults,

    // ==================== 坐标转换方法 ====================
    frameToPixel: (frames: number, timelineWidth: number) =>
      frameToPixel(
        frames,
        timelineWidth,
        unifiedViewportModule.totalDurationFrames.value,
        unifiedViewportModule.zoomLevel.value,
        unifiedViewportModule.scrollOffset.value,
      ),
    pixelToFrame: (pixel: number, timelineWidth: number) =>
      pixelToFrame(
        pixel,
        timelineWidth,
        unifiedViewportModule.totalDurationFrames.value,
        unifiedViewportModule.zoomLevel.value,
        unifiedViewportModule.scrollOffset.value,
      ),

    // ==================== 时间轴搜索工具函数 ====================
    getTimelineItemsByTrack: (trackId: string) =>
      getTimelineItemsByTrack(trackId, unifiedTimelineModule.timelineItems.value),
    findOverlappingTimelineItems: (startTime: number, endTime: number, excludeItemId?: string) =>
      findOverlappingTimelineItems(
        startTime,
        endTime,
        unifiedTimelineModule.timelineItems.value,
        excludeItemId,
      ),

    // ==================== 统一自动保存模块状态和方法 ====================

    // 自动保存状态
    autoSaveState: unifiedAutoSaveModule.autoSaveState,
    autoSaveConfig: unifiedAutoSaveModule.config,

    // 自动保存方法
    enableAutoSave: unifiedAutoSaveModule.enableAutoSave,
    disableAutoSave: unifiedAutoSaveModule.disableAutoSave,
    manualSave: unifiedAutoSaveModule.manualSave,
    triggerAutoSave: unifiedAutoSaveModule.triggerAutoSave,
    resetAutoSaveState: unifiedAutoSaveModule.resetAutoSaveState,

    // ==================== 视频缩略图方法 ====================
    requestThumbnails: unifiedVideoThumbnailModule.requestThumbnails,
    cancelThumbnailTasks: unifiedVideoThumbnailModule.cancelTasks,
    cleanupThumbnailScheduler: unifiedVideoThumbnailModule.cleanup,

    // ==================== 统一用户模块状态和方法 ====================

    // 用户认证状态
    currentUser: unifiedUserModule.currentUser,
    isLoggedIn: unifiedUserModule.isLoggedIn,
    username: unifiedUserModule.username,
    isLoggingIn: unifiedUserModule.isLoggingIn,
    isRegistering: unifiedUserModule.isRegistering,
    isUsingActivationCode: unifiedUserModule.isUsingActivationCode,

    // 用户认证方法
    login: unifiedUserModule.login,
    register: unifiedUserModule.register,
    logout: unifiedUserModule.logout,

    // 用户信息获取
    getCurrentUser: unifiedUserModule.getCurrentUser,
    checkLoginStatus: unifiedUserModule.checkLoginStatus,
    refreshBalance: unifiedUserModule.refreshBalance,

    // 激活码功能
    useActivationCode: unifiedUserModule.useActivationCode,

    // ==================== 工具函数导出 ====================
    getThumbnailUrl: unifiedVideoThumbnailModule.getThumbnailUrl,
    cachedThumbnails: unifiedVideoThumbnailModule.cachedThumbnails,

    // ==================== 统一吸附模块状态和方法 ====================

    // 吸附功能状态
    snapConfig: unifiedSnapModule.snapConfig,
    isSnapCalculating: unifiedSnapModule.isCalculating,
    isSnapCacheUpdating: unifiedSnapModule.isCacheUpdating,

    // 吸附功能方法
    updateSnapConfig: unifiedSnapModule.updateSnapConfig,
    calculateSnapPosition: unifiedSnapModule.calculateSnapPosition,
    collectSnapTargets: unifiedSnapModule.collectSnapTargets,
    clearSnapCache: unifiedSnapModule.clearCache,
    isSnapCacheValid: unifiedSnapModule.isCacheValid,
    getSnapSummary: unifiedSnapModule.getSnapSummary,

    // 拖拽集成方法
    startSnapDrag: unifiedSnapModule.startDrag,
    endSnapDrag: unifiedSnapModule.endDrag,

    // ==================== 统一目录模块状态和方法 ====================

    // 目录状态
    directories: unifiedDirectoryModule.directories,
    openTabs: unifiedDirectoryModule.openTabs,
    activeTabId: unifiedDirectoryModule.activeTabId,

    // 目录计算属性
    activeTab: unifiedDirectoryModule.activeTab,
    currentDir: unifiedDirectoryModule.currentDir,

    // 目录管理方法
    createDirectory: unifiedDirectoryModule.createDirectory,
    renameDirectory: unifiedDirectoryModule.renameDirectory,
    deleteDirectory: unifiedDirectoryModule.deleteDirectory, // 🆕 新增删除文件夹方法
    deleteAssetItem: unifiedDirectoryModule.deleteAssetItem,
    deleteMediaItem: unifiedDirectoryModule.deleteMediaItem, // 🆕 新增删除媒体项方法
    getDirectory: unifiedDirectoryModule.getDirectory,
    getSiblingItemNames: unifiedDirectoryModule.getSiblingItemNames,
    validateLibraryItemName: unifiedDirectoryModule.validateLibraryItemName,
    validateMoveItems: unifiedDirectoryModule.validateMoveItems,
    registerAssetLocation: unifiedDirectoryModule.registerAssetLocation,
    moveAssetToDirectory: unifiedDirectoryModule.moveAssetToDirectory,
    moveAssetsAtomically: unifiedDirectoryModule.moveAssetsAtomically,
    getAssetDirectoryId: unifiedDirectoryModule.getAssetDirectoryId,
    getAssetIdsInDirectory: unifiedDirectoryModule.getAssetIdsInDirectory,
    isDirectoryEmpty: unifiedDirectoryModule.isDirectoryEmpty,
    getDirectoryContent: unifiedDirectoryModule.getDirectoryContent,
    getBreadcrumb: unifiedDirectoryModule.getBreadcrumb,
    openTab: unifiedDirectoryModule.openTab,
    closeTab: unifiedDirectoryModule.closeTab,
    navigateToDir: unifiedDirectoryModule.navigateToDir,
    switchTab: unifiedDirectoryModule.switchTab,

    // 目录初始化和管理方法
    initializeRootDirectory: unifiedDirectoryModule.initializeRootDirectory,
    getAllDirectories: unifiedDirectoryModule.getAllDirectories,
    resetDirectories: unifiedDirectoryModule.resetDirectories,
    getDirectorySummary: unifiedDirectoryModule.getDirectorySummary,

    // 剪贴板状态
    clipboardState: unifiedDirectoryModule.clipboardState,

    // 剪贴板操作
    cut: unifiedDirectoryModule.cut,
    paste: unifiedDirectoryModule.paste,
    pasteLibraryItemsWithHistory,
    canPaste: unifiedDirectoryModule.canPaste,
    clearClipboard: unifiedDirectoryModule.clearClipboard,

    // 拖拽专用方法
    canDragToFolder: unifiedDirectoryModule.canDragToFolder,
    dragMoveMediaItems: unifiedDirectoryModule.dragMoveMediaItems,
    dragMoveFolder: unifiedDirectoryModule.dragMoveFolder,

    // 视图和排序状态
    viewMode: unifiedDirectoryModule.viewMode,
    sortBy: unifiedDirectoryModule.sortBy,
    sortOrder: unifiedDirectoryModule.sortOrder,

    // 视图和排序方法
    setViewMode: unifiedDirectoryModule.setViewMode,
    setSortBy: unifiedDirectoryModule.setSortBy,
    setSortOrder: unifiedDirectoryModule.setSortOrder,

    // ==================== 统一拖拽管理器方法 ====================

    // 拖拽核心方法
    startDrag: dragManager.startDrag,
    handleDragOver: dragManager.handleDragOver,
    handleDrop: dragManager.handleDrop,
    endDrag: dragManager.endDrag,
    getCurrentDragData: dragManager.getCurrentDragData,

    // 拖拽查询方法
    getSourceHandler: dragManager.getSourceHandler,
    getTargetHandler: dragManager.getTargetHandler,

    // ==================== UI 模块状态和方法 ====================

    // AI 面板状态
    isChatPanelVisible: unifiedUIModule.isChatPanelVisible,
    aiPanelActiveTab: unifiedUIModule.aiPanelActiveTab,
    librarySection: unifiedUIModule.librarySection,
    libraryRevealRequest: unifiedUIModule.libraryRevealRequest,

    // AI 面板状态管理方法
    setChatPanelVisible: unifiedUIModule.setChatPanelVisible,
    setLibrarySection: unifiedUIModule.setLibrarySection,
    requestLibraryAssetReveal: unifiedUIModule.requestLibraryAssetReveal,
    revealMediaInLibrary,
  }
})

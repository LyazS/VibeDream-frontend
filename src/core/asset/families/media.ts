import { validateSubjectMasks } from '@/core/segmentation/mask'
import type {
  AssetContent,
  AssetContentContext,
  AssetContentRepository,
  AssetCreateInput,
  AssetFamilyDefinition,
  AssetImportInput,
} from '@/core/asset/types'
import { assetStorageService, type AssetStorageService } from '@/core/asset/storage'
import { validateSubjectTracks } from '@/core/tracking/track'
import { toPackageFileContent } from '@/core/asset/content'
import { createAssetMetaFile } from '@/core/asset/meta'
import {
  DataSourceFactory,
  extractSourceData,
  type BaseDataSourcePersistedData,
  type UnifiedDataSourceData,
} from '@/core/datasource/core/DataSourceTypes'
import {
  createLinkedFileSource,
  isLinkedFileLocation,
  isLinkedFileRecord,
  type LinkedFileLocation,
} from '@/core/datasource/providers/linked-file/LinkedFileSource'
import {
  createUnifiedMediaItemData,
  type MediaStatus,
  type MediaTypeOrUnknown,
  type UnifiedMediaItemData,
  type UnifiedMediaItemMetadata,
} from '@/core/mediaitem/types'
import { MEDIA_FORMATS, type MediaFormatDefinition } from '@/core/asset/definitions/mediaFormats'

interface MediaAssetMetadata extends Record<string, unknown> {
  mediaType: MediaTypeOrUnknown
  info?: UnifiedMediaItemMetadata['info']
  duration?: number
  source: BaseDataSourcePersistedData | LinkedFileLocation
  mediaStatus?: 'error' | 'cancelled' | 'missing'
  indexing?: UnifiedMediaItemMetadata['indexing']
  musicAnalysis?: UnifiedMediaItemMetadata['musicAnalysis']
  subjectTracks?: UnifiedMediaItemMetadata['subjectTracks']
  subjectMasks?: UnifiedMediaItemMetadata['subjectMasks']
}

const MEDIA_TYPES = ['video', 'image', 'audio', 'unknown']
const TERMINAL_MEDIA_STATUSES = ['error', 'cancelled', 'missing']

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 媒体时长参与帧换算，不是有限非负数时丢弃而不是带进运行时。 */
function readMediaDuration(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    console.warn('[AssetMedia] 忽略无效的媒体时长', { duration: value })
    return undefined
  }
  return value
}

/**
 * 可选分析结果是后续流水线写入的附加数据，结构不认识时丢弃该字段即可，
 * 不能因此把整个媒体资产判为无效。
 */
function readOptionalObject<T>(value: unknown, key: string): T | undefined {
  if (value === undefined) return undefined
  if (!isPlainObject(value)) {
    console.warn(`[AssetMedia] 忽略无效的 ${key}`, { value })
    return undefined
  }
  return value as T
}

/**
 * 校验媒体 Meta。`mediaType` / `source` / `mediaStatus` 是结构字段，不合法时整份 Meta 无效；
 * 时长与分析结果属于附加数据，不合法时只丢弃字段。
 */
function parseMediaMetadata(value: unknown): MediaAssetMetadata {
  if (value === undefined) {
    return { mediaType: 'unknown', source: { type: 'user-selected' } }
  }
  if (!isPlainObject(value)) throw new Error('媒体 metadata 必须是对象')

  const mediaType = value.mediaType
  if (typeof mediaType !== 'string' || !MEDIA_TYPES.includes(mediaType)) {
    throw new Error('媒体 mediaType 无效')
  }

  const rawSource = value.source ?? { type: 'user-selected' }
  if (!isPlainObject(rawSource)) throw new Error('媒体 source 无效')
  let source: MediaAssetMetadata['source']
  if (rawSource.type === 'linked-file') {
    if (!isLinkedFileLocation(rawSource)) throw new Error('媒体 source 无效')
    source = rawSource
  } else if (rawSource.type === 'user-selected') {
    source = { type: 'user-selected' }
  } else {
    throw new Error('媒体 source 无效')
  }

  const mediaStatus = value.mediaStatus
  if (
    mediaStatus !== undefined &&
    (typeof mediaStatus !== 'string' || !TERMINAL_MEDIA_STATUSES.includes(mediaStatus))
  ) {
    throw new Error('媒体 mediaStatus 无效')
  }

  let masks: UnifiedMediaItemMetadata['subjectMasks']
  try {
    validateSubjectMasks(value.subjectMasks, mediaType)
    masks = value.subjectMasks
  } catch {
    // 未知扩展不影响素材恢复。普通保存保留磁盘原值，禁止覆盖或回收。
    console.warn('[AssetMedia] 主体蒙版格式无法识别')
  }
  validateSubjectTracks(value.subjectTracks)
  if (value.subjectTracks && mediaType !== 'video') throw new Error('主体轨迹仅适用于视频素材')
  const duration = readMediaDuration(value.duration)
  const indexing = readOptionalObject<NonNullable<UnifiedMediaItemMetadata['indexing']>>(
    value.indexing,
    'indexing',
  )
  const musicAnalysis = readOptionalObject<NonNullable<UnifiedMediaItemMetadata['musicAnalysis']>>(
    value.musicAnalysis,
    'musicAnalysis',
  )

  // 其余字段原样保留，让未知扩展数据仍能随 Meta 往返。
  const extras: Record<string, unknown> = { ...value }
  for (const key of [
    'mediaType',
    'source',
    'mediaStatus',
    'duration',
    'indexing',
    'musicAnalysis',
    'subjectMasks',
  ]) {
    delete extras[key]
  }

  return {
    ...extras,
    ...(masks?.length ? { subjectMasks: masks } : {}),
    mediaType: mediaType as MediaTypeOrUnknown,
    source,
    ...(mediaStatus === undefined
      ? {}
      : { mediaStatus: mediaStatus as MediaAssetMetadata['mediaStatus'] }),
    ...(duration === undefined ? {} : { duration }),
    ...(indexing === undefined ? {} : { indexing }),
    ...(musicAnalysis === undefined ? {} : { musicAnalysis }),
  }
}

function createMediaSource(source: MediaAssetMetadata['source']): UnifiedDataSourceData {
  if (source.type === 'linked-file') {
    // 保留损坏链接对应的时间轴片段和轨迹。缺失摘要时不传入可读记录，加载器会标记 damaged。
    return createLinkedFileSource(isLinkedFileRecord(source) ? source : undefined)
  }
  return DataSourceFactory.createUserSelectedSourceFromBaseData(source)
}

function getStorageOptions(context: AssetContentContext) {
  return {
    workspaceKey: context.workspaceKey,
    assertActive: context.assertActive,
    signal: context.signal,
  }
}

export function createMediaContentRepository(
  storage: AssetStorageService = assetStorageService,
): AssetContentRepository<UnifiedMediaItemData> {
  return {
    async read(asset, context) {
      return storage.readContent(context.projectId, asset, getStorageOptions(context))
    },
    async write(asset, content, context) {
      if (content.kind !== 'binary') throw new Error('媒体资产只能写入二进制内容')
      await storage.writeContent(context.projectId, asset, content, getStorageOptions(context))
    },
    async delete(asset, context) {
      await storage.deleteAssetFiles(
        context.projectId,
        asset,
        getStorageOptions(context),
        'content',
      )
    },
  }
}

export interface MediaFamilyOptions {
  storage?: AssetStorageService
}

export function createMediaFamilyDefinition(
  options: MediaFamilyOptions = {},
): AssetFamilyDefinition<UnifiedMediaItemData> {
  const storage = options.storage ?? assetStorageService
  const contentRepository = createMediaContentRepository(storage)

  return {
    family: 'media',
    storage: 'binary',
    formats: MEDIA_FORMATS,

    createAsset(input: AssetCreateInput): UnifiedMediaItemData {
      const metadata = input.metadata ? parseMediaMetadata(input.metadata) : undefined
      const source = metadata
        ? createMediaSource(metadata.source)
        : DataSourceFactory.createUserSelectedSourceFromBaseData({ type: 'user-selected' })
      if (source.type === 'linked-file' && !source.record) throw new Error('媒体 source 无效')
      return createUnifiedMediaItemData(input.id, input.name, source, {
        ext: input.content.extension,
        format: input.format.id,
        parentDirectoryId: input.parentDirectoryId,
        createdAt: input.createdAt,
        updatedAt: input.updatedAt,
        byteLength: input.content.byteLength,
        mimeType: input.content.mimeType,
        mediaType: metadata?.mediaType ?? 'unknown',
        duration: metadata?.duration,
        mediaStatus: metadata?.mediaStatus ?? 'pending',
        metadata: metadata
          ? {
              ...(metadata.info ? { info: metadata.info } : {}),
              ...(metadata.subjectMasks ? { subjectMasks: metadata.subjectMasks } : {}),
              ...(metadata.subjectTracks ? { subjectTracks: metadata.subjectTracks } : {}),
              ...(metadata.indexing ? { indexing: metadata.indexing } : {}),
              ...(metadata.musicAnalysis ? { musicAnalysis: metadata.musicAnalysis } : {}),
            }
          : undefined,
      })
    },

    hydrateAsset(meta): UnifiedMediaItemData {
      const metadata = parseMediaMetadata(meta.metadata)
      const category = MEDIA_FORMATS.find((format) => format.id === meta.format)?.category
      if (category && metadata.mediaType !== 'unknown' && metadata.mediaType !== category)
        throw new Error('媒体类型与格式不一致')
      if (metadata.info) {
        const { width, height, seconds, fps, frames, hasAudio } = metadata.info
        if (
          !isPlainObject(metadata.info) ||
          [width, height, frames].some(
            (value) => value !== undefined && (!Number.isSafeInteger(value) || value <= 0),
          ) ||
          [seconds, fps].some(
            (value) => value !== undefined && (!Number.isFinite(value) || value <= 0),
          ) ||
          (hasAudio !== undefined && typeof hasAudio !== 'boolean')
        )
          throw new Error('媒体尺寸或时长无效')
      }
      return createUnifiedMediaItemData(meta.id, meta.name, createMediaSource(metadata.source), {
        ext: meta.content.extension,
        format: meta.format,
        parentDirectoryId: meta.parentDirectoryId,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        byteLength: meta.content.byteLength,
        mimeType: meta.content.mimeType,
        mediaType: metadata.mediaType,
        duration: metadata.duration,
        mediaStatus: metadata.mediaStatus ?? 'pending',
        metadata:
          metadata.info ||
          metadata.indexing ||
          metadata.musicAnalysis ||
          metadata.subjectTracks ||
          metadata.subjectMasks
            ? {
                ...(metadata.info ? { info: metadata.info } : {}),
                ...(metadata.subjectMasks ? { subjectMasks: metadata.subjectMasks } : {}),
                ...(metadata.subjectTracks ? { subjectTracks: metadata.subjectTracks } : {}),
                ...(metadata.indexing ? { indexing: metadata.indexing } : {}),
                ...(metadata.musicAnalysis ? { musicAnalysis: metadata.musicAnalysis } : {}),
              }
            : undefined,
      })
    },

    parseMetadata(value) {
      return { ...parseMediaMetadata(value) }
    },

    serializeMeta(asset) {
      validateSubjectTracks(asset.metadata?.subjectTracks)
      validateSubjectMasks(asset.metadata?.subjectMasks, asset.mediaType)
      const terminalStatuses: MediaStatus[] = ['error', 'cancelled', 'missing']
      const metadata: MediaAssetMetadata = {
        mediaType: asset.mediaType,
        ...(asset.duration !== undefined ? { duration: asset.duration } : {}),
        source: extractSourceData(asset.source),
        ...(terminalStatuses.includes(asset.mediaStatus)
          ? { mediaStatus: asset.mediaStatus as MediaAssetMetadata['mediaStatus'] }
          : {}),
        ...(asset.metadata ? JSON.parse(JSON.stringify(asset.metadata)) : {}),
      }
      return createAssetMetaFile({
        id: asset.id,
        name: asset.name,
        parentDirectoryId: asset.parentDirectoryId,
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
        family: 'media',
        format: asset.format,
        content: { ...asset.content },
        metadata: { ...metadata },
      })
    },

    async importFile(input: AssetImportInput) {
      input.signal?.throwIfAborted()
      const format = input.format as MediaFormatDefinition
      const metadata = await format.readMetadata!(input)
      const content: AssetContent = { kind: 'binary', value: input.file }
      return { content, metadata }
    },

    contentRepository,
    adapters: {
      preview: { kind: 'media', supports: () => true },
      textEditor: {
        supports: (asset) => asset.format === 'media.svg' && asset.mediaType === 'image',
      },
      timeline: {
        visual: {
          kind: 'visual',
          supports: (asset) => asset.mediaType === 'video' || asset.mediaType === 'image',
        },
        audio: {
          kind: 'audio',
          supports: (asset) => asset.mediaType === 'audio' || asset.mediaType === 'video',
        },
      },
      packageFile: {
        supports: (asset) => asset.mediaType === 'image',
        async read(asset, context) {
          return toPackageFileContent(
            await contentRepository.read(asset as UnifiedMediaItemData, context),
          )
        },
      },
    },
  }
}

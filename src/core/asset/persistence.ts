import { validateSubjectMasks, type SubjectMask } from '@/core/segmentation/mask'
import { isEqual } from 'lodash'
import { withStorageLock } from '@/core/storage/withStorageLock'
import { extractSourceData } from '@/core/datasource/core/DataSourceTypes'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import { splitStoredTracks, validateSubjectTracks, type SubjectTrack } from '@/core/tracking/track'
import { toRaw } from 'vue'
import {
  withProjectLibraryLock,
  type ProjectLibraryLockContext,
} from '@/core/directory/libraryLock'
import {
  pruneLinkedHandles,
  withLinkedProjectLock,
  type LinkedProjectScope,
} from '@/core/datasource/providers/linked-file/LinkedMediaBindings'
import {
  createLinkedMediaReader,
  verifyLinkedContent,
} from '@/core/datasource/providers/linked-file/LinkedMediaReader'
import {
  isLinkedFileLocation,
  isLinkedFileRecord,
} from '@/core/datasource/providers/linked-file/LinkedFileSource'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { FileSystemError } from '@/core/filesystem/errors/FileSystemError'
import { ErrorCode } from '@/core/filesystem/errors/ErrorCodes'
import { allocateCopyName, normalizeLibraryName } from '@/core/directory/libraryName'
import { extractExtension } from '@/core/utils/mediaPathUtils'
import {
  generateBinaryAssetId,
  generateFontAssetId,
  generateMediaId,
  generateTextAssetId,
} from '@/core/utils/idGenerator'
import type {
  AssetContent,
  AssetContentContext,
  AssetContentMeta,
  AssetContentReadResult,
  AssetFamily,
  AssetMetaFile,
  AssetRecoveryErrorCode,
  LibraryAssetBase,
  NameNormalizationResult,
  UnifiedLibraryAssetData,
} from './types'
import { isInvalidAsset, isMediaAsset, isUnsupportedAsset } from './types'
import { assetContentByteLength, toContentBlob } from './content'
import { computeTextRevision } from './contentRevision'
import { createAssetFileInput, normalizeAssetExtension, type AssetRegistry } from './registry'

export interface InvalidAssetMetaRecord {
  path: string
  id: string
  rawMeta: unknown
  errorCode: AssetRecoveryErrorCode
  errorMessage: string
}

export type AssetPersistenceResult =
  | { success: true }
  | { success: false; code: 'persistence_failed'; recovered: true }
  | { success: false; code: 'rollback_failed'; recovered: false }

export class AssetOperationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'AssetOperationError'
  }
}
import { assetRegistry } from './registryInstance'
import { assetStorageService, type AssetStorageOptions, type AssetStorageService } from './storage'
import { assetRuntimeStore, type AssetRuntimeStore } from './runtimeStore'
import { AssetMetaValidationError, parseAssetMetaFile } from './meta'

export interface AssetPersistenceContext {
  projectId: string
  workspaceKey: string | null
  assertActive: () => void
}

interface ContentRollbackState {
  content: AssetContent | null
  contentMeta: AssetContentMeta
  updatedAt: string
  /** `undefined` 表示旧 Meta 无法读取，失败时不回滚 Meta。 */
  metaText: string | null | undefined
}

export type LinkedMetaCommit =
  | {
      source: import('@/core/datasource/providers/linked-file/LinkedFileSource').LinkedFileSourceData
      initial: true
    }
  | {
      source: import('@/core/datasource/providers/linked-file/LinkedFileSource').LinkedFileSourceData
      onCommitted: () => void
    }

export interface AssetPersistenceLibrary {
  getAsset(assetId: string): LibraryAssetBase | undefined
  hasDirectory(directoryId: string): boolean
  getSiblingItemNames(parentDirectoryId: string): string[]
  validateLibraryItemName(
    name: string,
    parentDirectoryId: string,
    excludeId?: string,
  ): NameNormalizationResult
  addAsset(asset: UnifiedLibraryAssetData): void
  removeAssetInLock(assetId: string, lockContext: ProjectLibraryLockContext): Promise<void>
}

export interface AssetImportRequest {
  file: File
  targetDirectoryId: string
  familyHint?: AssetFamily
  projectId?: string
  name?: string
  metadata?: Record<string, unknown>
  signal?: AbortSignal
}

export interface CreateAssetContentRequest {
  family: AssetFamily
  formatId: string
  name: string
  parentDirectoryId: string
  content: AssetContent
  extension?: string
  metadata?: Record<string, unknown>
  mimeType?: string
  projectId?: string
  signal?: AbortSignal
}

function getAssetIdPrefix(family: AssetFamily): string {
  switch (family) {
    case 'media':
      return generateMediaId()
    case 'text':
      return generateTextAssetId()
    case 'font':
      return generateFontAssetId()
    default:
      return generateBinaryAssetId()
  }
}

function assertContextActive(context: AssetPersistenceContext): void {
  try {
    context.assertActive()
  } catch {
    throw new AssetOperationError('workspace_changed', '素材所属工程或工作区已切换')
  }
}

function toContentContext(
  context: AssetPersistenceContext,
  signal?: AbortSignal,
): AssetContentContext {
  return {
    projectId: context.projectId,
    workspaceKey: context.workspaceKey,
    signal,
    assertActive: () => assertContextActive(context),
  }
}

function toStorageOptions(context: AssetPersistenceContext): AssetStorageOptions {
  return { workspaceKey: context.workspaceKey, assertActive: context.assertActive }
}

function getMetaFileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

export class AssetPersistenceService {
  private projectId = ''
  private session = {}
  private assetContexts = new WeakMap<UnifiedLibraryAssetData, AssetPersistenceContext>()
  private deletingAssets = new WeakSet<UnifiedLibraryAssetData>()
  /**
   * 本次会话内已经删除过文件的资产 id。删除期间才置位的 `deletingAssets` 无法阻止
   * 「删除完成后才落盘」的 Meta 写入（例如延迟的任务回调），这里保留墓碑用于拒绝复活。
   */
  private removedAssetIds = new Set<string>()
  private library: AssetPersistenceLibrary | null = null

  constructor(
    private readonly registry: AssetRegistry = assetRegistry,
    private readonly storage: AssetStorageService = assetStorageService,
    private readonly runtimeStore: AssetRuntimeStore = assetRuntimeStore,
  ) {}

  configureLibrary(library: AssetPersistenceLibrary): void {
    this.library = library
  }

  get currentProjectId(): string {
    return this.projectId
  }

  async initialize(projectId: string): Promise<void> {
    this.projectId = projectId
    this.session = {}
    this.assetContexts = new WeakMap()
    this.deletingAssets = new WeakSet()
    this.removedAssetIds = new Set()
    this.runtimeStore.clear()
    console.log(`[AssetPersistence] 初始化: ${projectId}`)
  }

  captureContext(): AssetPersistenceContext {
    const { projectId, session } = this
    const workspaceKey = fileSystemService.workspaceKey
    return {
      projectId,
      workspaceKey,
      assertActive: () => {
        if (
          !projectId ||
          this.session !== session ||
          fileSystemService.workspaceKey !== workspaceKey
        ) {
          throw new Error('素材所属工程或工作区已切换')
        }
      },
    }
  }

  bindAsset(asset: UnifiedLibraryAssetData): void {
    this.assetContexts.set(toRaw(asset), this.captureContext())
  }

  contextForAsset(asset: UnifiedLibraryAssetData): AssetPersistenceContext {
    return this.assetContexts.get(toRaw(asset)) ?? this.captureContext()
  }

  assertAssetActive(asset: UnifiedLibraryAssetData): void {
    this.contextForAsset(asset).assertActive()
    if (this.deletingAssets.has(toRaw(asset))) throw new Error('素材已删除或正在删除')
    if (this.removedAssetIds.has(asset.id)) throw new Error('素材已删除')
  }

  /**
   * 撤销删除时需要重新登记同一个素材：删除流程立下的墓碑必须先清除，
   * 否则重新写入正文和 Meta 会被当成「素材已删除」拒绝。
   */
  clearRemovedAssetMark(assetId: string): void {
    this.removedAssetIds.delete(assetId)
  }

  private async verifyContentWrite(
    asset: LibraryAssetBase,
    context: AssetPersistenceContext,
    expectedByteLength: number,
  ): Promise<void> {
    const valid = await this.storage.verifyContent(context.projectId, asset, expectedByteLength)
    if (!valid) {
      throw new AssetOperationError('persistence_failed', '正文写入后校验失败')
    }
  }
  private requireLibrary(): AssetPersistenceLibrary {
    if (!this.library) throw new Error('资产持久化库尚未配置')
    return this.library
  }
  private contentRepositoryFor(asset: LibraryAssetBase) {
    if (
      isUnsupportedAsset(asset as UnifiedLibraryAssetData) ||
      isInvalidAsset(asset as UnifiedLibraryAssetData)
    ) {
      return null
    }
    const resolved = this.registry.resolveByAsset(asset as { family: string; format: string })
    if (!resolved)
      throw new AssetOperationError('unsupported_format', `资产格式未注册: ${asset.format}`)
    return resolved.family.contentRepository
  }

  /** 保存路径同样要遵守 Format 的 `maxBytes`，不能只在创建时校验。 */
  private assertWithinFormatLimit(asset: LibraryAssetBase, byteLength: number): void {
    const format = this.registry.resolveByAsset(asset as { family: string; format: string })?.format
    if (format?.maxBytes !== undefined && byteLength > format.maxBytes) {
      throw new AssetOperationError('content_too_large', `资产内容超过格式限制: ${format.id}`)
    }
  }

  async importFile(request: AssetImportRequest): Promise<UnifiedLibraryAssetData> {
    const context = this.captureContext()
    if (request.projectId && request.projectId !== context.projectId) {
      throw new Error('导入所属工程已切换')
    }
    context.assertActive()
    request.signal?.throwIfAborted()

    const input = createAssetFileInput(request.file, request.familyHint)
    const { family, format } = await this.registry.resolveAndValidateFile(input)
    context.assertActive()
    request.signal?.throwIfAborted()

    let content: AssetContent
    let metadata: Record<string, unknown> | undefined
    if (family.importFile) {
      const imported = await family.importFile({
        ...input,
        projectId: context.projectId,
        targetDirectoryId: request.targetDirectoryId,
        format,
      })
      content = imported.content
      metadata = imported.metadata
    } else if (family.storage === 'text') {
      content = { kind: 'text', value: await input.file.text() } as AssetContent
    } else {
      content = { kind: 'binary', value: input.file } as AssetContent
    }
    if (!metadata && format.readMetadata) {
      metadata = await format.readMetadata(input)
    }
    metadata =
      request.metadata || metadata
        ? { ...(metadata ?? {}), ...(request.metadata ?? {}) }
        : undefined

    const normalizedFileExtension = normalizeAssetExtension(extractExtension(request.file.name))
    const supportedExtensions = format.extensions.map(normalizeAssetExtension)
    const extension = supportedExtensions.includes(normalizedFileExtension)
      ? normalizedFileExtension
      : supportedExtensions[0]!

    return this.createAssetWithContent(
      {
        family: family.family,
        formatId: format.id,
        name: request.name ?? request.file.name,
        parentDirectoryId: request.targetDirectoryId,
        content,
        extension,
        metadata,
        mimeType: request.file.type || format.mimeTypes?.[0],
        projectId: context.projectId,
        signal: request.signal,
      },
      'copy',
    )
  }

  async createTextAsset(request: {
    name: string
    ext: string
    parentDirectoryId: string
    content: string
    projectId?: string
    signal?: AbortSignal
  }): Promise<UnifiedLibraryAssetData> {
    const format = this.registry.getFormat(`text.${request.ext.replace(/^\./, '')}`)
    if (!format) throw new Error(`文本格式未注册: ${request.ext}`)
    return this.createAssetWithContent(
      {
        family: 'text',
        formatId: format.format.id,
        name: request.name,
        parentDirectoryId: request.parentDirectoryId,
        content: { kind: 'text', value: request.content },
        metadata: { encoding: 'utf-8' },
        projectId: request.projectId,
        signal: request.signal,
      },
      'error',
    )
  }

  async saveContent(
    asset: LibraryAssetBase,
    content: AssetContent,
    options: { expectedRevision?: string | null } = {},
  ): Promise<{ revision: string | null }> {
    const context = this.captureContext()
    const scope = { projectId: context.projectId, workspaceKey: context.workspaceKey }
    const save = async () => {
      assertContextActive(context)
      this.assertAssetActive(asset as UnifiedLibraryAssetData)
      if (this.library?.getAsset(asset.id) !== asset) {
        throw new Error('资产已删除或工程已切换')
      }

      const repository = this.contentRepositoryFor(asset)
      if (!repository) throw new AssetOperationError('unsupported_format', '资产正文无法写入')
      if (options.expectedRevision !== undefined) {
        await this.assertExpectedRevision(asset, context, options.expectedRevision)
      }
      const byteLength = assetContentByteLength(content)
      this.assertWithinFormatLimit(asset, byteLength)
      const rollbackState = await this.captureContentRollbackState(asset, context)
      try {
        await repository.write(asset, content, toContentContext(context))
        await this.verifyContentWrite(asset, context, byteLength)
        assertContextActive(context)
      } catch (error) {
        // 正文可能已经部分落盘：恢复到写入前状态，避免磁盘内容与 Meta 不一致。
        await this.rollbackFailedContentSave(asset, rollbackState, context, { restoreMeta: false })
        throw error
      }

      asset.content = {
        ...asset.content,
        byteLength,
      }
      asset.updatedAt = new Date().toISOString()

      let saved: boolean
      try {
        saved = await this.writeMeta(asset as UnifiedLibraryAssetData, context)
      } catch (error) {
        await this.rollbackFailedContentSave(asset, rollbackState, context)
        throw error
      }
      if (!saved) {
        await this.rollbackFailedContentSave(asset, rollbackState, context)
        throw new Error('保存资产 Meta 失败')
      }
      // 保存成功后把新版本一并交回调用方，下一次保存才能带上 expectedRevision。
      return {
        revision: content.kind === 'text' ? await computeTextRevision(content.value) : null,
      }
    }
    // 回滚也会写回旧 Meta。与蒙版、轨迹提交共用素材锁，覆盖快照到回滚的整个周期。
    return withProjectLibraryLock(scope, () =>
      asset.family === 'media' ? this.withMediaLock(context, asset.id, save) : save(),
    )
  }

  /**
   * 版本校验在工程素材库锁内完成，避免「校验通过 → 别人写入 → 自己覆盖」的窗口。
   */
  private async assertExpectedRevision(
    asset: LibraryAssetBase,
    context: AssetPersistenceContext,
    expectedRevision: string | null,
  ): Promise<void> {
    const repository = this.contentRepositoryFor(asset)
    if (!repository) throw new AssetOperationError('unsupported_format', '资产正文无法校验')
    let current: AssetContent
    try {
      current = await repository.read(asset, toContentContext(context))
    } catch (error) {
      if (isContentNotFoundError(error)) {
        throw new AssetOperationError('content_missing', '正文文件缺失')
      }
      throw error
    }
    const currentRevision =
      current.kind === 'text' ? await computeTextRevision(current.value) : null
    if (currentRevision !== expectedRevision) {
      throw new AssetOperationError('content_conflict', '正文已被其他操作修改')
    }
  }

  private async captureContentRollbackState(
    asset: LibraryAssetBase,
    context: AssetPersistenceContext,
  ): Promise<ContentRollbackState> {
    let content: AssetContent | null = null
    if (await this.storage.contentExists(context.projectId, asset)) {
      const repository = this.contentRepositoryFor(asset)
      if (repository) {
        content = await repository.read(asset, toContentContext(context))
      }
    }

    let metaText: string | null | undefined
    try {
      const metaPath = this.storage.getMetaPath(context.projectId, asset.id)
      metaText = (await fileSystemService.fileExists(metaPath))
        ? await fileSystemService.readFile(metaPath)
        : null
    } catch (error) {
      console.warn(
        '[AssetPersistence] 无法读取旧 Meta，Meta 保存失败时不会回滚 Meta',
        { id: asset.id },
        error,
      )
    }

    return {
      content,
      contentMeta: { ...asset.content },
      updatedAt: asset.updatedAt,
      metaText,
    }
  }

  /**
   * 正文写入后失败时的回滚。`restoreMeta` 为 false 表示 Meta 还没写，
   * 只需要恢复正文，避免多余地改写别人可能已经更新的 Meta。
   */
  private async rollbackFailedContentSave(
    asset: LibraryAssetBase,
    state: ContentRollbackState,
    context: AssetPersistenceContext,
    options: { restoreMeta?: boolean } = {},
  ): Promise<void> {
    try {
      await this.restoreContentRollbackState(asset, state, context, options)
    } catch (error) {
      console.error('[AssetPersistence] 保存失败后回滚正文失败', { id: asset.id }, error)
      throw new AssetOperationError('rollback_failed', '保存失败且回滚失败')
    }
  }

  private async restoreContentRollbackState(
    asset: LibraryAssetBase,
    state: ContentRollbackState,
    context: AssetPersistenceContext,
    options: { restoreMeta?: boolean } = {},
  ): Promise<void> {
    // 删除是终态：删除流程可能在保存过程中已经把 Meta/正文删掉并立了墓碑，
    // 这时把保存前的快照写回去等于让素材复活（库集合里已经没有它了）。
    const raw = toRaw(asset) as UnifiedLibraryAssetData
    if (this.deletingAssets.has(raw) || this.removedAssetIds.has(asset.id)) return

    asset.content = state.contentMeta
    asset.updatedAt = state.updatedAt
    const storageOptions = { workspaceKey: context.workspaceKey }
    const restoreMeta = options.restoreMeta !== false
    let failure: unknown

    try {
      const repository = this.contentRepositoryFor(asset)
      if (repository) {
        if (state.content) await repository.write(asset, state.content, toContentContext(context))
        else await repository.delete(asset, toContentContext(context))
      } else if (state.content) {
        await this.storage.writeContent(context.projectId, asset, state.content, storageOptions)
      } else {
        await this.storage.deleteAssetFiles(context.projectId, asset, storageOptions, 'content')
      }
    } catch (error) {
      failure = error
    }

    if (restoreMeta && state.metaText !== undefined) {
      try {
        const metaPath = this.storage.getMetaPath(context.projectId, asset.id)
        if (state.metaText === null) {
          if (await fileSystemService.fileExists(metaPath)) {
            await fileSystemService.deleteFile(metaPath, storageOptions)
          }
        } else {
          await this.storage.writeMetaContent(
            context.projectId,
            asset.id,
            state.metaText,
            storageOptions,
          )
        }
      } catch (error) {
        failure ??= error
      }
    }

    if (failure) throw failure
  }

  async contentExists(asset: LibraryAssetBase): Promise<boolean> {
    const context = this.captureContext()
    return this.storage.contentExists(context.projectId, asset)
  }
  /**
   * 读取资产正文。每次都读盘，结果只返回给调用方，框架层不保留任何副本。
   * 调用方负责获得能力授权；返回的二进制对象不进入 Vue 响应式状态。
   */
  async readContent(
    asset: LibraryAssetBase,
    options: { signal?: AbortSignal } = {},
  ): Promise<AssetContentReadResult> {
    // 使用资产绑定的上下文：工程或工作区已切换时读取旧资产必须报 workspace_changed。
    const context = this.contextForAsset(asset as UnifiedLibraryAssetData)
    const repository = this.contentRepositoryFor(asset)
    if (!repository) throw new AssetOperationError('unsupported_format', '资产正文无法读取')
    const contentContext = toContentContext(context, options.signal)
    contentContext.assertActive()
    options.signal?.throwIfAborted()
    let content: AssetContent
    try {
      content = await repository.read(asset, contentContext)
    } catch (error) {
      if (isContentNotFoundError(error)) {
        throw await this.missingContentError(asset, context)
      }
      throw error
    }
    contentContext.assertActive()
    options.signal?.throwIfAborted()
    return {
      content,
      revision:
        content.kind === 'text' ? await computeTextRevision(content.value, options.signal) : null,
      byteLength: assetContentByteLength(content),
    }
  }

  /**
   * 正文缺失时区分两种情况：Meta 仍在说明只有正文文件丢了（content_missing，
   * 可重试或报告）；Meta 也不在当前工程说明资产不属于本次会话（workspace_changed，终止）。
   */
  private async missingContentError(
    asset: LibraryAssetBase,
    context: AssetPersistenceContext,
  ): Promise<AssetOperationError> {
    let metaExists = true
    try {
      metaExists = await this.storage.metaExists(context.projectId, asset.id)
    } catch (error) {
      console.warn('[AssetPersistence] 无法确认资产 Meta 是否存在', { id: asset.id }, error)
    }
    return metaExists
      ? new AssetOperationError('content_missing', '正文文件缺失')
      : new AssetOperationError('workspace_changed', '素材所属工程或工作区已切换')
  }

  // Serialize the entire read/merge/write, including publication to the reactive asset.
  // The filesystem's project lock alone only serializes individual writes.
  private withMediaLock<T>(context: AssetPersistenceContext, id: string, run: () => Promise<T>) {
    const key =
      'lightcut:media-meta:' + JSON.stringify([context.workspaceKey, context.projectId, id])
    return withStorageLock(key, async () => {
      const locks = globalThis.navigator?.locks
      return locks?.request ? locks.request(key, { mode: 'exclusive' }, run) : run()
    })
  }

  async commitSubjectTrack(
    asset: UnifiedMediaItemData,
    context: AssetPersistenceContext,
    previous: SubjectTrack | undefined,
    next: SubjectTrack | undefined,
  ): Promise<void> {
    return this.commitMediaAnalysis(asset, context, 'subjectTracks', previous, next)
  }

  async commitSubjectMask(
    asset: UnifiedMediaItemData,
    context: AssetPersistenceContext,
    previous: SubjectMask | undefined,
    next: SubjectMask | undefined,
  ): Promise<void> {
    return this.commitMediaAnalysis(asset, context, 'subjectMasks', previous, next)
  }

  private async commitMediaAnalysis(
    asset: UnifiedMediaItemData,
    context: AssetPersistenceContext,
    ...[key, previous, next]:
      | ['subjectTracks', SubjectTrack | undefined, SubjectTrack | undefined]
      | ['subjectMasks', SubjectMask | undefined, SubjectMask | undefined]
  ) {
    const label = key === 'subjectTracks' ? '轨迹' : '蒙版'
    const id = previous?.id ?? next?.id
    if (!id || (next && id !== next.id)) throw new Error(label + ' ID 无效')
    const source = asset.source
    const mediaType = asset.mediaType
    const assertActive = () => {
      context.assertActive()
      this.assertAssetActive(asset)
      if (
        asset.source !== source ||
        asset.mediaType !== mediaType ||
        (mediaType !== 'video' && !(key === 'subjectMasks' && mediaType === 'image')) ||
        (this.library && toRaw(this.library.getAsset(asset.id)) !== toRaw(asset))
      )
        throw new Error('素材已变化')
      if (
        !isEqual(
          asset.metadata?.[key]?.find((item) => item.id === id),
          previous,
        )
      ) {
        throw new Error(label + '已变化，请重新打开')
      }
    }

    await this.withMediaLock(context, asset.id, async () => {
      assertActive()
      const meta = parseAssetMetaFile(await this.storage.readMeta(context.projectId, asset.id))
      assertActive()
      const metadata = meta.metadata
      if (
        meta.id !== asset.id ||
        meta.family !== 'media' ||
        metadata?.mediaType !== mediaType ||
        !isEqual(metadata.source, extractSourceData(source))
      )
        throw new Error('素材记录已变化')

      function merge<T extends SubjectTrack | SubjectMask>(items: T[], replacement: T | undefined) {
        const index = items.findIndex((item) => item.id === id)
        if (!isEqual(items[index], previous)) throw new Error(label + '版本冲突，请重新打开')
        if (replacement) items[index < 0 ? items.length : index] = replacement
        else items.splice(index, 1)
        return items
      }
      let updated
      if (key === 'subjectMasks') {
        validateSubjectMasks(metadata.subjectMasks, mediaType)
        const masks = merge([...(metadata.subjectMasks ?? [])], next)
        validateSubjectMasks(masks, mediaType)
        updated = { subjectMasks: masks }
        metadata.subjectMasks = masks
      } else {
        const { tracks, unsupported } = splitStoredTracks(metadata.subjectTracks)
        merge(tracks, next)
        validateSubjectTracks(tracks)
        updated = { subjectTracks: tracks }
        metadata.subjectTracks = [...tracks, ...unsupported]
      }
      if (Array.isArray(metadata[key]) && !metadata[key].length) delete metadata[key]
      meta.updatedAt = new Date().toISOString()
      await this.storage.writeMeta(context.projectId, meta, {
        workspaceKey: context.workspaceKey,
        assertActive,
      })
      assertActive()
      asset.updatedAt = meta.updatedAt
      if (updated[key]?.length) asset.metadata = { ...asset.metadata, ...updated }
      else if (asset.metadata) delete asset.metadata[key]
    })
  }

  async saveMeta(
    asset: UnifiedLibraryAssetData,
    context: AssetPersistenceContext = this.contextForAsset(asset),
    linkedCommit?: LinkedMetaCommit,
  ): Promise<boolean> {
    const source = isMediaAsset(asset) ? asset.source : undefined
    if (!isMediaAsset(asset) || (asset.mediaType !== 'video' && asset.mediaType !== 'image'))
      return this.writeMeta(asset, context, linkedCommit)
    return this.withMediaLock(context, asset.id, async () => {
      if (asset.source !== source) return false
      return this.writeMeta(asset, context, linkedCommit)
    })
  }

  private async writeMeta(
    asset: UnifiedLibraryAssetData,
    context: AssetPersistenceContext = this.contextForAsset(asset),
    linkedCommit?: LinkedMetaCommit,
  ): Promise<boolean> {
    const workspaceKey = context.workspaceKey ?? fileSystemService.workspaceKey
    const previousSource = isMediaAsset(asset) ? asset.source : undefined
    const assertActive = () => {
      context.assertActive()
      if (this.deletingAssets.has(toRaw(asset))) throw new Error('素材已删除或正在删除')
      if (this.removedAssetIds.has(asset.id)) throw new Error('素材已删除')
      if (isMediaAsset(asset) && asset.source !== previousSource) throw new Error('链接来源已更新')
    }

    try {
      assertActive()
      asset.updatedAt = new Date().toISOString()
      const serializedAsset =
        linkedCommit && isMediaAsset(asset)
          ? { ...toRaw(asset), source: linkedCommit.source }
          : asset
      const meta = isUnsupportedAsset(asset)
        ? {
            ...asset.meta,
            name: asset.name,
            parentDirectoryId: asset.parentDirectoryId,
            updatedAt: asset.updatedAt,
          }
        : this.registry.getFamily(asset.family)?.serializeMeta(serializedAsset as never)
      if (!meta) throw new Error(`资产 Family 未注册: ${asset.family}`)
      // 普通元数据写入不能用当前标签页的旧快照覆盖其他标签页的分析结果。
      if (
        isMediaAsset(asset) &&
        (asset.mediaType === 'video' || asset.mediaType === 'image') &&
        meta.metadata &&
        !(linkedCommit && 'initial' in linkedCommit) &&
        (await this.storage.metaExists(context.projectId, asset.id))
      ) {
        const current = parseAssetMetaFile(await this.storage.readMeta(context.projectId, asset.id))
        if (current.id !== asset.id || current.family !== 'media') throw new Error('素材身份已变化')
        if (
          current.metadata?.source &&
          !isEqual(current.metadata.source, extractSourceData(asset.source))
        ) {
          throw new Error('素材来源已变化')
        }
        const tracks = current.metadata?.subjectTracks
        splitStoredTracks(tracks)
        if (tracks) meta.metadata.subjectTracks = tracks
        else delete meta.metadata.subjectTracks
        if (current.metadata?.subjectMasks !== undefined)
          meta.metadata.subjectMasks = current.metadata.subjectMasks
        else delete meta.metadata.subjectMasks
      }
      await this.storage.writeMetaContent(
        context.projectId,
        meta.id,
        JSON.stringify(meta, null, 2),
        { workspaceKey, assertActive },
        linkedCommit ? ('initial' in linkedCommit ? 'create' : linkedCommit) : undefined,
      )
      // 写入期间资产被删除（自动保存/任务回调与删除并发）：撤销这次 Meta，避免素材复活。
      if (this.removedAssetIds.has(asset.id)) {
        await this.discardMetaOfRemovedAsset(asset, context)
        throw new Error('素材已删除')
      }
      return true
    } catch (error) {
      console.error('[AssetPersistence] 保存 Meta 失败', { id: asset.id }, error)
      return false
    }
  }
  /** 已删除资产的 Meta 写入只能发生在并发窗口里：写入成功后立刻撤销，且不当作保存成功。 */
  private async discardMetaOfRemovedAsset(
    asset: UnifiedLibraryAssetData,
    context: AssetPersistenceContext,
  ): Promise<void> {
    try {
      await this.storage.deleteAssetFiles(
        context.projectId,
        asset,
        { workspaceKey: context.workspaceKey },
        'meta',
      )
    } catch (error) {
      console.warn('[AssetPersistence] 无法撤销已删除资产的 Meta', { id: asset.id }, error)
    }
  }
  private async metaStillOnDisk(
    context: AssetPersistenceContext,
    asset: LibraryAssetBase,
  ): Promise<boolean> {
    try {
      return await this.storage.metaExists(context.projectId, asset.id)
    } catch (error) {
      console.warn('[AssetPersistence] 无法确认资产 Meta 是否存在', { id: asset.id }, error)
      // 无法确认时按「仍在」处理：宁可保留墓碑，也不要让已删除的素材被写回。
      return true
    }
  }

  async saveMediaToProject(
    asset: UnifiedLibraryAssetData,
    file: File,
    context: AssetPersistenceContext = this.contextForAsset(asset),
  ): Promise<{
    success: boolean
    mediaId?: string
    storagePath?: string
    isReused?: boolean
    code?: 'persistence_failed' | 'rollback_failed'
    recovered?: boolean
    error?: string
  }> {
    if (!isMediaAsset(asset)) return { success: false, error: '不是媒体资产' }
    let rollbackState: ContentRollbackState | undefined
    let metaAttempted = false
    let contentAttempted = false
    try {
      context.assertActive()
      this.assertWithinFormatLimit(asset, file.size)
      rollbackState = await this.captureContentRollbackState(asset, context)
      context.assertActive()
      asset.content = {
        ...asset.content,
        mimeType: asset.content.mimeType || file.type || undefined,
        byteLength: file.size,
      }
      const repository = this.contentRepositoryFor(asset)
      if (!repository) throw new AssetOperationError('unsupported_format', '媒体正文无法写入')
      contentAttempted = true
      await repository.write(asset, { kind: 'binary', value: file }, toContentContext(context))
      await this.verifyContentWrite(asset, context, file.size)
      context.assertActive()
      metaAttempted = true
      const saved = await this.saveMeta(asset, context)
      if (!saved) throw new Error('保存 Meta 文件失败')
      return {
        success: true,
        mediaId: asset.id,
        storagePath: `assets/${asset.id}${asset.content.extension}`,
        isReused: false,
      }
    } catch (error) {
      let rollbackError: unknown
      if (contentAttempted && rollbackState) {
        try {
          await this.rollbackFailedContentSave(asset, rollbackState, context, {
            restoreMeta: metaAttempted,
          })
        } catch (restoreError) {
          rollbackError = restoreError
        }
      }
      return {
        success: false,
        code: rollbackError ? 'rollback_failed' : 'persistence_failed',
        recovered: !rollbackError,
        error:
          rollbackError instanceof Error
            ? rollbackError.message
            : error instanceof Error
              ? error.message
              : String(error),
      }
    }
  }

  async loadMediaFile(
    asset: UnifiedLibraryAssetData,
    options: {
      context?: AssetPersistenceContext
      linkedReader?: ReturnType<typeof createLinkedMediaReader>
      verifyContent?: boolean
      signal?: AbortSignal
    } = {},
  ): Promise<File> {
    if (!isMediaAsset(asset)) throw new Error('不是媒体资产')
    const context = options.context ?? this.contextForAsset(asset)
    context.assertActive()
    options.signal?.throwIfAborted()
    if (asset.source.type === 'linked-file') {
      const record = asset.source.record
      const workspaceKey = context.workspaceKey ?? fileSystemService.workspaceKey
      if (!workspaceKey) throw new Error('工作区不可用')
      const reader =
        options.linkedReader ??
        createLinkedMediaReader({ ...context, workspaceKey }, fileSystemService)
      const file = await reader.read(asset)
      if (options.verifyContent && record) await verifyLinkedContent(record, file, options.signal)
      if (asset.source.type !== 'linked-file' || asset.source.record !== record) {
        throw new Error('链接来源已变化')
      }
      context.assertActive()
      options.signal?.throwIfAborted()
      return file
    }

    const repository = this.contentRepositoryFor(asset)
    if (!repository) throw new AssetOperationError('unsupported_format', '媒体正文无法读取')
    const content = await repository.read(asset, toContentContext(context))
    context.assertActive()
    if (content.kind !== 'binary') throw new Error('媒体正文不是二进制')
    const blob = toContentBlob(content.value)
    return new File([blob], `${asset.id}${asset.content.extension}`, {
      type: asset.content.mimeType ?? 'application/octet-stream',
    })
  }

  async verifyMediaFileExists(asset: LibraryAssetBase): Promise<boolean> {
    try {
      return await this.storage.contentExists(this.projectId, asset)
    } catch {
      return false
    }
  }

  async scanProjectMeta(context: AssetPersistenceContext = this.captureContext()): Promise<{
    metaFiles: AssetMetaFile[]
    invalidMetaFiles: InvalidAssetMetaRecord[]
    hasEmptyFiles: boolean
    complete: boolean
  }> {
    const metaFiles: AssetMetaFile[] = []
    const invalidMetaFiles: InvalidAssetMetaRecord[] = []
    let complete = true
    let hasEmptyFiles = false
    try {
      context.assertActive()
      const paths = await this.storage.scanMetaFiles(context.projectId, toStorageOptions(context))
      for (const path of paths) {
        context.assertActive()
        const id = getMetaFileName(path).replace(/\.meta$/, '')
        let rawMeta: unknown = null
        try {
          rawMeta = await this.storage.readMeta(context.projectId, id)
          if (rawMeta === null) {
            hasEmptyFiles = true
            continue
          }
          const meta = parseAssetMetaFile(rawMeta)
          if (meta.id !== id) {
            throw new AssetMetaValidationError(
              'meta_id_mismatch',
              `Meta 文件名 id 与内部 id 不一致: ${id} / ${meta.id}`,
            )
          }
          metaFiles.push(meta)
        } catch (error) {
          complete = false
          const validation =
            error instanceof AssetMetaValidationError
              ? error
              : new AssetMetaValidationError(
                  'meta_invalid',
                  error instanceof Error ? error.message : '资产 Meta 文件格式无效',
                )
          invalidMetaFiles.push({
            path,
            id,
            rawMeta,
            errorCode: validation.code,
            errorMessage: validation.message,
          })
          console.warn('[AssetPersistence] 保留无效 Meta', { path, code: validation.code }, error)
        }
      }
      context.assertActive()
    } catch (error) {
      complete = false
      console.warn('[AssetPersistence] 扫描资产 Meta 失败', error)
    }
    return { metaFiles, invalidMetaFiles, complete, hasEmptyFiles }
  }

  async reconcileLinkedHandles(
    scope: LinkedProjectScope,
    context: AssetPersistenceContext,
    scanned?: Awaited<ReturnType<AssetPersistenceService['scanProjectMeta']>>,
  ): Promise<void> {
    const { complete, metaFiles } = scanned ?? (await this.scanProjectMeta(context))
    if (!complete) return
    context.assertActive()
    const referenced = new Set<string>()
    for (const meta of metaFiles) {
      if (meta.family !== 'media') continue
      const source = meta.metadata?.source
      if (isLinkedFileLocation(source)) referenced.add(source.handleId)
    }
    await pruneLinkedHandles(scope, referenced)
  }

  async deleteAssetFiles(
    asset: UnifiedLibraryAssetData,
    options: { linkedLockHeld?: boolean } = {},
  ): Promise<{
    success: boolean
    deletedMedia: boolean
    deletedMeta: boolean
    error?: string
  }> {
    const context = this.contextForAsset(asset)
    const workspaceKey = context.workspaceKey ?? fileSystemService.workspaceKey
    this.assertAssetActive(asset)
    this.deletingAssets.add(toRaw(asset))
    // 先立墓碑再删文件：删除期间或删除之后才落盘的 Meta 写入会被拒绝并撤销。
    this.removedAssetIds.add(asset.id)
    try {
      const linked = this.isLinkedAsset(asset)
      if (!linked) {
        const hadContent = await this.storage.contentExists(context.projectId, asset)
        const repository = this.contentRepositoryFor(asset)
        if (repository) {
          if (hadContent) await repository.delete(asset, toContentContext(context))
        } else if (hadContent) {
          await this.storage.deleteAssetFiles(
            context.projectId,
            asset,
            toStorageOptions(context),
            'content',
          )
        }
        const deleted = await this.storage.deleteAssetFiles(
          context.projectId,
          asset,
          toStorageOptions(context),
          'meta',
        )
        return {
          success: true,
          deletedMedia: hadContent,
          deletedMeta: deleted.deletedMeta,
        }
      }

      if (!workspaceKey) throw new Error('工作区不可用')
      const scope = { projectId: context.projectId, workspaceKey }
      const removeMeta = async (): Promise<void> => {
        context.assertActive()
        const deleted = await this.storage.deleteAssetFiles(
          context.projectId,
          asset,
          toStorageOptions(context),
          'all',
        )
        if (!deleted.deletedMeta && (await this.storage.metaExists(context.projectId, asset.id))) {
          throw new Error('链接媒体 Meta 删除失败')
        }
        await this.reconcileLinkedHandles(scope, context).catch((error) => {
          console.warn('链接句柄回收将延后到下次打开工程', error)
        })
      }
      if (options.linkedLockHeld) await removeMeta()
      else await withLinkedProjectLock(scope, removeMeta)
      return { success: true, deletedMedia: false, deletedMeta: true }
    } catch (error) {
      // 删除失败但 Meta 仍在：撤销墓碑，避免这个仍然存在的资产再也保存不了 Meta。
      if (await this.metaStillOnDisk(context, asset)) this.removedAssetIds.delete(asset.id)
      return {
        success: false,
        deletedMedia: false,
        deletedMeta: false,
        error: error instanceof Error ? error.message : String(error),
      }
    } finally {
      this.deletingAssets.delete(toRaw(asset))
    }
  }
  private isLinkedAsset(asset: UnifiedLibraryAssetData): boolean {
    if (isMediaAsset(asset)) return asset.source.type === 'linked-file'
    if (isInvalidAsset(asset)) return Boolean(asset.meta && metaHasLinkedSource(asset.meta))
    if (isUnsupportedAsset(asset)) return metaHasLinkedSource(asset.meta)
    return false
  }
  private async createAssetWithContent(
    request: CreateAssetContentRequest,
    nameConflict: 'error' | 'copy',
  ): Promise<UnifiedLibraryAssetData> {
    const context = this.captureContext()
    if (request.projectId && request.projectId !== context.projectId) {
      throw new AssetOperationError('workspace_changed', '创建所属工程已切换')
    }
    const library = this.requireLibrary()
    const scope = { projectId: context.projectId, workspaceKey: context.workspaceKey }

    return withProjectLibraryLock(scope, async (lockContext) => {
      context.assertActive()
      request.signal?.throwIfAborted()
      if (!library.hasDirectory(request.parentDirectoryId)) {
        throw new AssetOperationError('directory_not_found', '目标素材目录不存在')
      }

      const normalizedName = normalizeLibraryName(request.name)
      if (!normalizedName) {
        throw new AssetOperationError('invalid_name', '素材名称不能为空')
      }

      let assetName: string
      if (nameConflict === 'copy') {
        const occupied = new Set(library.getSiblingItemNames(request.parentDirectoryId))
        assetName = allocateCopyName(normalizedName, occupied)
      } else {
        const validation = library.validateLibraryItemName(
          normalizedName,
          request.parentDirectoryId,
        )
        if (!validation.ok) throw new AssetOperationError(validation.code, validation.error)
        assetName = validation.normalizedName
      }

      const resolved = this.registry.getFormat(request.formatId)
      if (!resolved || resolved.family.family !== request.family) {
        throw new AssetOperationError('unsupported_format', `资产格式未注册: ${request.formatId}`)
      }
      const format = resolved.format
      const extension = request.extension ?? format.extensions[0]
      if (!extension) {
        throw new AssetOperationError('invalid_format', `资产格式缺少扩展名: ${format.id}`)
      }
      const normalizedExtension = normalizeAssetExtension(extension)
      const supportedExtensions = format.extensions.map(normalizeAssetExtension)
      if (!supportedExtensions.includes(normalizedExtension)) {
        throw new AssetOperationError('invalid_extension', `资产扩展名与格式不匹配: ${extension}`)
      }
      if (request.content.kind !== resolved.family.storage) {
        throw new AssetOperationError(
          'invalid_content_kind',
          `资产正文类型与 Family 不匹配: ${request.family}`,
        )
      }
      const now = new Date().toISOString()
      const mimeType = request.mimeType || format.mimeTypes?.[0]
      const byteLength = assetContentByteLength(request.content)
      if (format.maxBytes !== undefined && byteLength > format.maxBytes) {
        throw new AssetOperationError('content_too_large', `资产内容超过格式限制: ${format.id}`)
      }
      const contentMeta = {
        storageKind: resolved.family.storage,
        extension: normalizeAssetExtension(extension),
        ...(mimeType ? { mimeType } : {}),
        byteLength,
      }

      const asset = resolved.family.createAsset({
        id: getAssetIdPrefix(request.family),
        name: assetName,
        parentDirectoryId: request.parentDirectoryId,
        format,
        content: contentMeta,
        metadata: request.metadata,
        createdAt: now,
        updatedAt: now,
      }) as UnifiedLibraryAssetData

      let contentWritten = false
      let metaWritten = false
      let added = false
      try {
        context.assertActive()
        const repository = this.contentRepositoryFor(asset)
        if (!repository) throw new AssetOperationError('unsupported_format', '资产正文无法写入')
        await repository.write(asset, request.content, toContentContext(context))
        await this.verifyContentWrite(asset, context, contentMeta.byteLength)
        contentWritten = true
        context.assertActive()

        const meta = resolved.family.serializeMeta(asset as never)
        await this.storage.writeMeta(context.projectId, meta, toStorageOptions(context))
        metaWritten = true
        context.assertActive()

        library.addAsset(asset)
        added = true
        this.bindAsset(asset)
        return asset
      } catch (error) {
        if (added) {
          await library.removeAssetInLock(asset.id, lockContext).catch((cleanupError) => {
            console.warn('[AssetPersistence] 导入失败后清理资产失败', cleanupError)
          })
        } else {
          if (metaWritten) {
            await this.storage
              .deleteAssetFiles(context.projectId, asset, toStorageOptions(context), 'meta')
              .catch(() => undefined)
          }
          if (contentWritten) {
            const repository = this.contentRepositoryFor(asset)
            if (repository) {
              await repository.delete(asset, toContentContext(context))
            } else {
              await this.storage.deleteAssetFiles(
                context.projectId,
                asset,
                toStorageOptions(context),
                'content',
              )
            }
          }
        }
        if (error instanceof AssetOperationError) throw error
        throw new AssetOperationError(
          'persistence_failed',
          error instanceof Error ? error.message : '保存资产失败',
        )
      }
    })
  }
}

function metaHasLinkedSource(meta: AssetMetaFile): boolean {
  const source = meta.metadata?.source
  return isLinkedFileRecord(source)
}

/**
 * 文件系统适配器的缺失错误形态不统一：OPFS 抛 `FileSystemError`（FILE_NOT_FOUND），
 * File System Access 抛 `DOMException: NotFoundError` 后由服务包装成通用错误，
 * 测试替身可能只抛普通 `Error('File not found')`。三者都视为正文缺失。
 */
function isContentNotFoundError(error: unknown): boolean {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current && !seen.has(current)) {
    seen.add(current)
    if (current instanceof FileSystemError) {
      if (current.code === ErrorCode.FILE_NOT_FOUND) return true
      current = current.cause
      continue
    }
    if (current instanceof Error) {
      if (current.name === 'NotFoundError') return true
      if (/not found|no such file|enoent|不存在/i.test(current.message)) return true
      current = current.cause
      continue
    }
    return false
  }
  return false
}

export const assetPersistenceService = new AssetPersistenceService()

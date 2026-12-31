import { abortable } from '@/core/utils/abortable'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import type { ProjectWriteOptions } from '@/core/filesystem/core/FileSystemService'
import { toContentBlob } from './content'
import type { AssetContent, AssetMetaFile, LibraryAssetBase } from './types'

export interface AssetStorageFileSystem {
  paths: {
    getAssetsDirPath(projectId: string): string
    getAssetContentPath(
      projectId: string,
      asset: { id: string; content: { extension: string } },
    ): string
    getAssetMetaPath(projectId: string, assetId: string): string
  }
  checkPermission(forcePrompt?: boolean, signal?: AbortSignal): Promise<{ hasAccess: boolean }>
  directoryExists(path: string, signal?: AbortSignal): Promise<boolean>
  createDirectory(path: string, options?: ProjectWriteOptions): Promise<void>
  readFile(path: string, signal?: AbortSignal): Promise<string>
  readFileAsBlob(path: string, signal?: AbortSignal): Promise<Blob>
  writeFile(path: string, content: string | Blob, options?: ProjectWriteOptions): Promise<void>
  fileExists(path: string, signal?: AbortSignal): Promise<boolean>
  deleteFile(path: string, options?: ProjectWriteOptions): Promise<void>
  listDirectory(
    path: string,
  ): Promise<Array<{ path: string; name: string; kind: 'file' | 'directory' }>>
  commitLinkedMediaMeta?(
    path: string,
    content: string,
    options: ProjectWriteOptions,
    commit: 'create' | { onCommitted: () => void },
  ): Promise<void>
}
export interface AssetStorageOptions {
  workspaceKey: string | null
  assertActive?: () => void
  /** 可中止读取和排队中的修改。 */
  signal?: AbortSignal
}

/**
 * 统一内容与 Meta 的物理存储。业务模块只传资产元数据，不拼接路径。
 */
export class AssetStorageService {
  constructor(private readonly fileSystem: AssetStorageFileSystem = fileSystemService) {}

  getContentPath(projectId: string, asset: LibraryAssetBase): string {
    return this.fileSystem.paths.getAssetContentPath(projectId, asset)
  }

  getMetaPath(projectId: string, assetId: string): string {
    return this.fileSystem.paths.getAssetMetaPath(projectId, assetId)
  }

  getAssetsDirPath(projectId: string): string {
    return this.fileSystem.paths.getAssetsDirPath(projectId)
  }

  async ensureAssetsDirectory(projectId: string, options: AssetStorageOptions): Promise<void> {
    options.signal?.throwIfAborted()
    const permission = await abortable(
      this.fileSystem.checkPermission(false, options.signal),
      options.signal,
    )
    options.assertActive?.()
    if (!permission.hasAccess) throw new Error('未设置工作目录')

    const path = this.getAssetsDirPath(projectId)
    if (!(await this.fileSystem.directoryExists(path, options.signal))) {
      options.assertActive?.()
      await this.fileSystem.createDirectory(path, options)
    }
    options.assertActive?.()
  }

  async readContent(
    projectId: string,
    asset: LibraryAssetBase,
    options: AssetStorageOptions,
  ): Promise<AssetContent> {
    const checkActive = () => {
      options.assertActive?.()
      options.signal?.throwIfAborted()
    }
    checkActive()
    const path = this.getContentPath(projectId, asset)
    const blob = await this.fileSystem.readFileAsBlob(path, options.signal)
    checkActive()
    if (asset.content.storageKind === 'text') {
      const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        await abortable(blob.arrayBuffer(), options.signal),
      )
      checkActive()
      return { kind: 'text', value }
    }
    return { kind: 'binary', value: blob }
  }

  async writeContent(
    projectId: string,
    asset: LibraryAssetBase,
    content: AssetContent,
    options: AssetStorageOptions,
  ): Promise<void> {
    options.assertActive?.()
    await this.ensureAssetsDirectory(projectId, options)
    if (content.kind === 'text') {
      await this.fileSystem.writeFile(this.getContentPath(projectId, asset), content.value, options)
      return
    }

    const blob = toContentBlob(content.value)
    await this.fileSystem.writeFile(this.getContentPath(projectId, asset), blob, options)
  }

  async contentExists(
    projectId: string,
    asset: LibraryAssetBase,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return this.fileSystem.fileExists(this.getContentPath(projectId, asset), signal)
  }
  async verifyContent(
    projectId: string,
    asset: LibraryAssetBase,
    expectedByteLength: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const path = this.getContentPath(projectId, asset)
    signal?.throwIfAborted()
    if (!(await this.fileSystem.fileExists(path, signal))) return false
    signal?.throwIfAborted()
    // 只比较尺寸：readFileAsBlob 在 OPFS/File System Access 下拿的是 File 句柄，
    // `size` 属于元数据，不会把整份正文读进内存；旧写法对文本要整读一遍再编码一遍，
    // 与写入的成本同量级，GB 级素材每次保存都多一次全量 I/O。
    const blob = await this.fileSystem.readFileAsBlob(path, signal)
    return blob.size === expectedByteLength
  }

  async metaExists(projectId: string, assetId: string, signal?: AbortSignal): Promise<boolean> {
    return this.fileSystem.fileExists(this.getMetaPath(projectId, assetId), signal)
  }

  async readMeta(
    projectId: string,
    assetId: string,
    signal?: AbortSignal,
  ): Promise<unknown | null> {
    const content = await this.fileSystem.readFile(this.getMetaPath(projectId, assetId), signal)
    signal?.throwIfAborted()
    if (content.length === 0) return null
    return JSON.parse(content) as unknown
  }
  async writeMeta(
    projectId: string,
    meta: AssetMetaFile,
    options: AssetStorageOptions,
  ): Promise<void> {
    await this.writeMetaContent(projectId, meta.id, JSON.stringify(meta, null, 2), options)
  }

  async writeMetaContent(
    projectId: string,
    assetId: string,
    content: string,
    options: AssetStorageOptions,
    commit?: 'create' | { onCommitted: () => void },
  ): Promise<void> {
    options.assertActive?.()
    await this.ensureAssetsDirectory(projectId, options)
    const path = this.getMetaPath(projectId, assetId)
    if (commit && this.fileSystem.commitLinkedMediaMeta) {
      await this.fileSystem.commitLinkedMediaMeta(path, content, options, commit)
      return
    }
    await this.fileSystem.writeFile(path, content, options)
  }

  async scanMetaFiles(projectId: string, options: AssetStorageOptions): Promise<string[]> {
    options.assertActive?.()
    const path = this.getAssetsDirPath(projectId)
    if (!(await this.fileSystem.directoryExists(path))) return []
    const entries = await this.fileSystem.listDirectory(path)
    options.assertActive?.()
    return entries
      .filter((entry) => entry.kind === 'file' && entry.name.endsWith('.meta'))
      .map((entry) => entry.path)
  }

  async deleteAssetFiles(
    projectId: string,
    asset: LibraryAssetBase,
    options: AssetStorageOptions,
    target: 'all' | 'content' | 'meta' = 'all',
  ): Promise<{ deletedContent: boolean; deletedMeta: boolean }> {
    options.assertActive?.()
    let deletedContent = false
    let deletedMeta = false

    if (target !== 'meta') {
      const contentPath = this.getContentPath(projectId, asset)
      if (await this.fileSystem.fileExists(contentPath, options.signal)) {
        await this.fileSystem.deleteFile(contentPath, options)
        deletedContent = true
      }
    }

    if (target !== 'content') {
      const metaPath = this.getMetaPath(projectId, asset.id)
      if (await this.fileSystem.fileExists(metaPath, options.signal)) {
        await this.fileSystem.deleteFile(metaPath, options)
        deletedMeta = true
      }
    }

    return { deletedContent, deletedMeta }
  }
}

export const assetStorageService = new AssetStorageService()

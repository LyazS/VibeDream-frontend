import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import type { ProjectWriteOptions } from '@/core/filesystem/core/FileSystemService'
import type { TextLibraryAssetData } from './types'

export interface TextAssetFileSystem {
  paths: {
    getMediaPath(projectId: string, asset: { id: string; ext: string }): string
    getMetaPath(projectId: string, assetId: string): string
  }
  readFile(path: string): Promise<string>
  writeFile(path: string, content: string | Blob, options?: ProjectWriteOptions): Promise<void>
  fileExists(path: string): Promise<boolean>
  deleteFile(path: string, options?: ProjectWriteOptions): Promise<void>
}

/**
 * 文本资产正文文件仓储。Meta 由 globalMetaFileManager 统一写入。
 */
export class TextAssetRepository {
  constructor(private readonly fileSystem: TextAssetFileSystem = fileSystemService) {}

  getContentPath(projectId: string, asset: TextLibraryAssetData): string {
    return this.fileSystem.paths.getMediaPath(projectId, asset)
  }

  getMetaPath(projectId: string, assetId: string): string {
    return this.fileSystem.paths.getMetaPath(projectId, assetId)
  }

  async contentExists(projectId: string, asset: TextLibraryAssetData): Promise<boolean> {
    return this.fileSystem.fileExists(this.getContentPath(projectId, asset))
  }

  async readContent(projectId: string, asset: TextLibraryAssetData): Promise<string> {
    return this.fileSystem.readFile(this.getContentPath(projectId, asset))
  }

  async writeContent(
    projectId: string,
    asset: TextLibraryAssetData,
    content: string,
    options: ProjectWriteOptions,
  ): Promise<void> {
    await this.fileSystem.writeFile(this.getContentPath(projectId, asset), content, options)
  }

  async deleteContent(
    projectId: string,
    asset: TextLibraryAssetData,
    options: ProjectWriteOptions,
  ): Promise<void> {
    const path = this.getContentPath(projectId, asset)
    if (await this.fileSystem.fileExists(path)) {
      await this.fileSystem.deleteFile(path, options)
    }
  }

  async deleteMetaFile(
    projectId: string,
    assetId: string,
    options: ProjectWriteOptions,
  ): Promise<void> {
    const path = this.getMetaPath(projectId, assetId)
    if (await this.fileSystem.fileExists(path)) {
      await this.fileSystem.deleteFile(path, options)
    }
  }
}

export const textAssetRepository = new TextAssetRepository()

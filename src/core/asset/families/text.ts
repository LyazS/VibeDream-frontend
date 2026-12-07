import type {
  AssetContent,
  AssetContentContext,
  AssetContentRepository,
  AssetCreateInput,
  AssetFamilyDefinition,
  AssetImportInput,
  LibraryAssetBase,
} from '@/core/asset/types'
import { assetStorageService, type AssetStorageService } from '@/core/asset/storage'
import { toPackageFileContent } from '@/core/asset/content'
import { createAssetMetaFile } from '@/core/asset/meta'
import {
  TEXT_FILE_DEFINITIONS,
  isTextFileExtension,
  type TextFileExtension,
  type TextLanguage,
} from '@/core/text-assets/textFileDefinitions'
import {
  createTextLibraryAssetData,
  getTextAssetFormatId,
  type TextAssetMetadata,
  type TextLibraryAssetData,
} from '@/core/text-assets/types'
import { TEXT_FORMATS } from '@/core/asset/definitions/textFormats'

function getTextExtension(asset: TextLibraryAssetData): TextFileExtension {
  const extension = asset.content.extension
  if (!isTextFileExtension(extension)) throw new Error(`文本扩展名无效: ${extension}`)
  return extension
}

function parseTextMetadata(value: unknown): TextAssetMetadata | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null) throw new Error('文本 metadata 无效')
  const record = value as Record<string, unknown>
  if (record.encoding !== 'utf-8') throw new Error('文本编码必须是 utf-8')
  if (typeof record.language !== 'string') throw new Error('文本 language 缺失')
  return { encoding: 'utf-8', language: record.language as TextLanguage }
}

function getStorageOptions(context: AssetContentContext) {
  return {
    workspaceKey: context.workspaceKey,
    assertActive: context.assertActive,
    signal: context.signal,
  }
}

export function createTextContentRepository(
  storage: AssetStorageService = assetStorageService,
): AssetContentRepository<TextLibraryAssetData> {
  return {
    async read(asset, context) {
      return storage.readContent(context.projectId, asset, getStorageOptions(context))
    },
    async write(asset, content, context) {
      if (content.kind !== 'text') throw new Error('文本资产只能写入文本内容')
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

export interface TextFamilyOptions {
  storage?: AssetStorageService
}

export function createTextFamilyDefinition(
  options: TextFamilyOptions = {},
): AssetFamilyDefinition<TextLibraryAssetData> {
  const storage = options.storage ?? assetStorageService
  const contentRepository = createTextContentRepository(storage)

  return {
    family: 'text',
    storage: 'text',
    formats: TEXT_FORMATS,

    createAsset(input: AssetCreateInput): TextLibraryAssetData {
      const extension = input.format.extensions[0]
      if (!isTextFileExtension(extension)) throw new Error(`文本格式无效: ${input.format.id}`)
      return createTextLibraryAssetData(
        input.id,
        input.name,
        extension,
        input.parentDirectoryId,
        {
          createdAt: input.createdAt,
          updatedAt: input.updatedAt,
          byteLength: input.content.byteLength,
        },
      )
    },

    hydrateAsset(meta): TextLibraryAssetData {
      const extension = meta.content.extension
      if (!isTextFileExtension(extension)) throw new Error(`文本扩展名未注册: ${extension}`)
      if (meta.format !== getTextAssetFormatId(extension)) {
        throw new Error(`文本格式与扩展名不一致: ${meta.format}`)
      }
      parseTextMetadata(meta.metadata)
      return createTextLibraryAssetData(meta.id, meta.name, extension, meta.parentDirectoryId, {
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        byteLength: meta.content.byteLength,
      })
    },

    parseMetadata(value) {
      const metadata = parseTextMetadata(value)
      return metadata ? { ...metadata } : undefined
    },

    serializeMeta(asset) {
      const extension = getTextExtension(asset)
      const metadata: TextAssetMetadata = {
        encoding: 'utf-8',
        language: TEXT_FILE_DEFINITIONS[extension].language,
      }
      return createAssetMetaFile({
        id: asset.id,
        name: asset.name,
        parentDirectoryId: asset.parentDirectoryId,
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
        family: 'text',
        format: asset.format,
        content: { ...asset.content },
        metadata: { ...metadata },
      })
    },

    async importFile(input: AssetImportInput) {
      const bytes = await input.readBytes()
      input.signal?.throwIfAborted()
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        throw new Error('文本文件不是有效的 UTF-8')
      }
      if (text.includes('\u0000')) throw new Error('文本文件包含二进制 NUL 字节')
      const metadata = input.format.readMetadata
        ? await input.format.readMetadata(input)
        : { encoding: 'utf-8', language: 'plaintext' }
      const content: AssetContent = { kind: 'text', value: text }
      return { content, metadata }
    },

    contentRepository,
    adapters: {
      preview: { kind: 'text', supports: () => true },
      textEditor: { supports: () => true },
      packageFile: {
        supports: () => true,
        async read(asset, context) {
          return toPackageFileContent(
            await contentRepository.read(asset as TextLibraryAssetData, context),
          )
        },
      },
    },
  }
}

export function isTextLibraryAsset(asset: LibraryAssetBase): asset is TextLibraryAssetData {
  return asset.family === 'text'
}
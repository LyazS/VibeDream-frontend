import type {
  AssetContent,
  AssetContentContext,
  AssetContentRepository,
  AssetCreateInput,
  AssetFamilyDefinition,
  AssetImportInput,
} from '@/core/asset/types'
import { assetStorageService, type AssetStorageService } from '@/core/asset/storage'
import { toPackageFileContent } from '@/core/asset/content'
import { createAssetMetaFile } from '@/core/asset/meta'
import { FONT_FORMATS } from '@/core/asset/definitions/fontFormats'
import { createFontLibraryAssetData, type FontLibraryAssetData } from '@/core/font-assets/factory'
import type { FontAssetExtension, FontAssetMetadata } from '@/core/font-assets/types'

function getStorageOptions(context: AssetContentContext) {
  return {
    workspaceKey: context.workspaceKey,
    assertActive: context.assertActive,
    signal: context.signal,
  }
}

function parseFontMetadata(value: unknown): FontAssetMetadata | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null) throw new Error('字体 metadata 无效')
  const record = value as Record<string, unknown>
  if (record.fontFamily !== undefined && typeof record.fontFamily !== 'string') {
    throw new Error('字体 fontFamily 无效')
  }
  if (record.subfamily !== undefined && typeof record.subfamily !== 'string') {
    throw new Error('字体 subfamily 无效')
  }
  if (
    record.weight !== undefined &&
    (typeof record.weight !== 'number' || !Number.isInteger(record.weight))
  ) {
    throw new Error('字体 weight 无效')
  }
  if (record.style !== undefined && record.style !== 'normal' && record.style !== 'italic') {
    throw new Error('字体 style 无效')
  }
  return {
    ...(record.fontFamily ? { fontFamily: record.fontFamily } : {}),
    ...(record.subfamily ? { subfamily: record.subfamily } : {}),
    ...(record.weight ? { weight: record.weight } : {}),
    ...(record.style ? { style: record.style } : {}),
  }
}

export function createFontContentRepository(
  storage: AssetStorageService = assetStorageService,
): AssetContentRepository<FontLibraryAssetData> {
  return {
    async read(asset, context) {
      return storage.readContent(context.projectId, asset, getStorageOptions(context))
    },
    async write(asset, content, context) {
      if (content.kind !== 'binary') throw new Error('字体资产只能写入二进制内容')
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

export interface FontFamilyOptions {
  storage?: AssetStorageService
}

export function createFontFamilyDefinition(
  options: FontFamilyOptions = {},
): AssetFamilyDefinition<FontLibraryAssetData> {
  const storage = options.storage ?? assetStorageService
  const contentRepository = createFontContentRepository(storage)

  return {
    family: 'font',
    storage: 'binary',
    formats: FONT_FORMATS,

    createAsset(input: AssetCreateInput): FontLibraryAssetData {
      const extension = input.content.extension as FontAssetExtension
      if (extension !== '.ttf' && extension !== '.otf') {
        throw new Error(`字体扩展名无效: ${extension}`)
      }
      return createFontLibraryAssetData(input.id, input.name, extension, input.parentDirectoryId, {
        createdAt: input.createdAt,
        updatedAt: input.updatedAt,
        byteLength: input.content.byteLength,
        metadata: parseFontMetadata(input.metadata),
      })
    },

    hydrateAsset(meta): FontLibraryAssetData {
      const extension = meta.content.extension as FontAssetExtension
      if (extension !== '.ttf' && extension !== '.otf') {
        throw new Error(`字体扩展名无效: ${extension}`)
      }
      return createFontLibraryAssetData(meta.id, meta.name, extension, meta.parentDirectoryId, {
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        byteLength: meta.content.byteLength,
        metadata: parseFontMetadata(meta.metadata),
      })
    },

    parseMetadata(value) {
      const metadata = parseFontMetadata(value)
      return metadata ? { ...metadata } : undefined
    },

    serializeMeta(asset) {
      return createAssetMetaFile({
        id: asset.id,
        name: asset.name,
        parentDirectoryId: asset.parentDirectoryId,
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
        family: 'font',
        format: asset.format,
        content: { ...asset.content },
        ...(asset.metadata ? { metadata: { ...asset.metadata } } : {}),
      })
    },

    async importFile(input: AssetImportInput) {
      input.signal?.throwIfAborted()
      const metadata = input.format.readMetadata
        ? await input.format.readMetadata(input)
        : undefined
      const content: AssetContent = { kind: 'binary', value: input.file }
      return { content, metadata }
    },

    contentRepository,
    adapters: {
      preview: { kind: 'font', supports: () => true },
      packageFile: {
        supports: () => true,
        async read(asset, context) {
          return toPackageFileContent(
            await contentRepository.read(asset as FontLibraryAssetData, context),
            context.signal,
          )
        },
      },
    },
  }
}

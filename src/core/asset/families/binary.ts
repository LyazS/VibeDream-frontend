import type {
  AssetContentContext,
  AssetContentRepository,
  AssetCreateInput,
  AssetFamilyDefinition,
} from '@/core/asset/types'
import { assetStorageService, type AssetStorageService } from '@/core/asset/storage'
import { toPackageFileContent } from '@/core/asset/content'
import { createAssetMetaFile } from '@/core/asset/meta'
import {
  createBinaryLibraryAssetData,
  type BinaryLibraryAssetData,
} from '@/core/binary-assets/types'
import { arrayBytes, type ArrayLayout } from '../files/npy'
import { BINARY_FORMATS } from '@/core/asset/definitions/binaryFormats'

function getStorageOptions(context: AssetContentContext) {
  return {
    workspaceKey: context.workspaceKey,
    assertActive: context.assertActive,
    signal: context.signal,
  }
}

function parseBinaryMetadata(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('二进制资产 metadata 无效')
  }
  return { ...(value as Record<string, unknown>) }
}

export function createBinaryContentRepository(
  storage: AssetStorageService = assetStorageService,
): AssetContentRepository<BinaryLibraryAssetData> {
  return {
    async read(asset, context) {
      return storage.readContent(context.projectId, asset, getStorageOptions(context))
    },
    async write(asset, content, context) {
      if (content.kind !== 'binary') throw new Error('二进制资产只能写入二进制内容')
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

export interface BinaryFamilyOptions {
  storage?: AssetStorageService
}

/**
 * `binary` 只承载显式注册的格式。未知文件不会自动进入该 Family；LUT、GLB
 * 等格式通过 Format Definition 注册后才会被导入。
 */
export function createBinaryFamilyDefinition(
  options: BinaryFamilyOptions = {},
): AssetFamilyDefinition<BinaryLibraryAssetData> {
  const storage = options.storage ?? assetStorageService
  const contentRepository = createBinaryContentRepository(storage)

  return {
    family: 'binary',
    storage: 'binary',
    formats: BINARY_FORMATS,

    createAsset(input: AssetCreateInput): BinaryLibraryAssetData {
      return createBinaryLibraryAssetData({
        id: input.id,
        name: input.name,
        format: input.format.id,
        parentDirectoryId: input.parentDirectoryId,
        content: { ...input.content },
        createdAt: input.createdAt,
        updatedAt: input.updatedAt,
        metadata: parseBinaryMetadata(input.metadata),
      })
    },

    hydrateAsset(meta): BinaryLibraryAssetData {
      if (
        meta.format === 'binary.npy' &&
        (!meta.metadata ||
          arrayBytes(meta.metadata as unknown as ArrayLayout) >= meta.content.byteLength)
      )
        throw new Error('NPY 元数据无效')
      return createBinaryLibraryAssetData({
        id: meta.id,
        name: meta.name,
        format: meta.format,
        parentDirectoryId: meta.parentDirectoryId,
        content: { ...meta.content },
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        metadata: parseBinaryMetadata(meta.metadata),
      })
    },

    parseMetadata(value) {
      return parseBinaryMetadata(value)
    },

    serializeMeta(asset) {
      return createAssetMetaFile({
        id: asset.id,
        name: asset.name,
        parentDirectoryId: asset.parentDirectoryId,
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
        family: asset.family,
        format: asset.format,
        content: { ...asset.content },
        metadata: asset.metadata,
      })
    },

    contentRepository,
    adapters: {
      packageFile: {
        supports: () => true,
        async read(asset, context) {
          return toPackageFileContent(await contentRepository.read(asset, context), context.signal)
        },
      },
    },
  }
}

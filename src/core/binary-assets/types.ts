import { reactive } from 'vue'
import type { AssetContentMeta, LibraryAssetBase } from '@/core/asset/types'

/**
 * 显式注册的二进制资产。具体格式信息放在 metadata 中，由 Format 的
 * readMetadata 产生，例如 LUT 的尺寸和 domain。
 */
export interface BinaryLibraryAssetData extends LibraryAssetBase {
  family: 'binary'
  metadata?: Record<string, unknown>
  readonly ext: string
}

export interface CreateBinaryLibraryAssetInput {
  id: string
  name: string
  format: string
  parentDirectoryId: string
  content: AssetContentMeta
  createdAt: string
  updatedAt: string
  metadata?: Record<string, unknown>
}

export function createBinaryLibraryAssetData(
  input: CreateBinaryLibraryAssetInput,
): BinaryLibraryAssetData {
  return reactive({
    id: input.id,
    name: input.name,
    parentDirectoryId: input.parentDirectoryId,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    family: 'binary' as const,
    format: input.format,
    content: { ...input.content },
    ...(input.metadata ? { metadata: { ...input.metadata } } : {}),
    get ext(): string {
      return this.content.extension
    },
  }) as BinaryLibraryAssetData
}

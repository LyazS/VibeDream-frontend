import { reactive } from 'vue'
import type { LibraryAssetBase } from '@/core/asset/types'
import type {
  FontAssetExtension,
  FontAssetFormatId,
  FontAssetMetadata,
} from './types'

export interface FontLibraryAssetData extends LibraryAssetBase {
  family: 'font'
  format: FontAssetFormatId
  readonly ext: FontAssetExtension
  metadata?: FontAssetMetadata
}

export interface CreateFontLibraryAssetOptions {
  createdAt?: string
  updatedAt?: string
  byteLength?: number
  metadata?: FontAssetMetadata
}

const FONT_MIME_TYPES: Record<FontAssetExtension, string> = {
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
}

export function createFontLibraryAssetData(
  id: string,
  name: string,
  ext: FontAssetExtension,
  parentDirectoryId: string,
  options: CreateFontLibraryAssetOptions = {},
): FontLibraryAssetData {
  const now = new Date().toISOString()
  return reactive({
    id,
    name,
    parentDirectoryId,
    createdAt: options.createdAt ?? now,
    updatedAt: options.updatedAt ?? options.createdAt ?? now,
    family: 'font' as const,
    format: (ext === '.ttf' ? 'font.ttf' : 'font.otf') satisfies FontAssetFormatId,
    content: {
      storageKind: 'binary' as const,
      extension: ext,
      mimeType: FONT_MIME_TYPES[ext],
      byteLength: options.byteLength ?? 0,
    },
    ...(options.metadata ? { metadata: options.metadata } : {}),
    get ext(): FontAssetExtension {
      return this.content.extension as FontAssetExtension
    },
  }) as FontLibraryAssetData
}
import { reactive } from 'vue'
import type { AssetContentStatus, LibraryAssetBase } from '@/core/asset/types'
import {
  isTextFileExtension,
  TEXT_FILE_DEFINITIONS,
  type TextFileExtension,
  type TextLanguage,
} from './textFileDefinitions'

export type TextContentStatus = AssetContentStatus

export interface TextAssetMetadata {
  encoding: 'utf-8'
  language: TextLanguage
}

export interface TextLibraryAssetData extends LibraryAssetBase {
  family: 'text'
  readonly ext: TextFileExtension
}

export interface CreateTextLibraryAssetOptions {
  createdAt?: string
  updatedAt?: string
  byteLength?: number
}

export function getTextAssetFormatId(ext: TextFileExtension): string {
  return `text${ext}`
}

export function createTextLibraryAssetData(
  id: string,
  name: string,
  ext: TextFileExtension,
  parentDirectoryId: string,
  options: CreateTextLibraryAssetOptions = {},
): TextLibraryAssetData {
  if (!isTextFileExtension(ext)) {
    throw new Error('Invalid text file extension')
  }

  const now = new Date().toISOString()
  return reactive({
    id,
    name,
    parentDirectoryId,
    createdAt: options.createdAt ?? now,
    updatedAt: options.updatedAt ?? options.createdAt ?? now,
    family: 'text' as const,
    format: getTextAssetFormatId(ext),
    content: {
      storageKind: 'text' as const,
      extension: ext,
      mimeType: TEXT_FILE_DEFINITIONS[ext].mimeType,
      byteLength: options.byteLength ?? 0,
    },
    get ext(): TextFileExtension {
      return this.content.extension as TextFileExtension
    },
  }) as TextLibraryAssetData
}
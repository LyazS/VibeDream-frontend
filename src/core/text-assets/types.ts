import { reactive } from 'vue'
import type { LibraryAssetBase } from '@/core/asset/types'
import {
  isTextFileExtension,
  type TextFileExtension,
  type TextLanguage,
} from './textFileDefinitions'

export type TextContentStatus = 'idle' | 'loading' | 'ready' | 'missing' | 'error' | 'saving'

export interface TextLibraryAssetRuntime {
  /** 只在当前工程会话中保存已读取的正文。 */
  content: string | null
  contentStatus: TextContentStatus
  errorMessage?: string
}

export interface TextLibraryAssetData extends LibraryAssetBase {
  assetKind: 'text'
  ext: TextFileExtension
  runtime: TextLibraryAssetRuntime
}

export interface TextAssetMetaFile {
  version: '1.0.0'
  id: string
  assetKind: 'text'
  name: string
  ext: TextFileExtension
  createdAt: string
  updatedAt: string
  parentDirectoryId: string
  encoding: 'utf-8'
  language: TextLanguage
}

export interface CreateTextLibraryAssetOptions {
  createdAt?: string
  updatedAt?: string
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
    assetKind: 'text' as const,
    id,
    name,
    ext,
    createdAt: options.createdAt ?? now,
    updatedAt: options.updatedAt ?? options.createdAt ?? now,
    parentDirectoryId,
    runtime: {
      content: null,
      contentStatus: 'idle' as TextContentStatus,
    },
  })
}

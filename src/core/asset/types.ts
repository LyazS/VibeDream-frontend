import type { BinaryLibraryAssetData } from '@/core/binary-assets/types'
import type { FontLibraryAssetData } from '@/core/font-assets/factory'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { TextLibraryAssetData } from '@/core/text-assets/types'

export type AssetFamily = 'media' | 'text' | 'font' | 'binary'
export type AssetFamilyId = string
export type AssetFormatId = string
export type AssetStorageKind = 'text' | 'binary'

export interface AssetContentMeta {
  storageKind: AssetStorageKind
  extension: string
  mimeType?: string
  byteLength: number
  contentSha256?: string
}

export interface LibraryAssetBase {
  id: string
  name: string
  parentDirectoryId: string
  createdAt: string
  updatedAt: string
  family: AssetFamilyId
  format: AssetFormatId
  content: AssetContentMeta
}

/** 二进制正文以 Blob 为规范形态，字节数组只在需要解析的消费方物化。 */
export type AssetContent = { kind: 'text'; value: string } | { kind: 'binary'; value: Blob }
/** 单次正文读取的结果。内容只在调用方作用域内存在，框架层不保留。 */
export interface AssetContentReadResult {
  content: AssetContent
  /** 内容版本：文本为 UTF-8 字节的 SHA-256，二进制为 null */
  revision: string | null
  byteLength: number
}

/** 效果包等打包消费方需要可直接解析的字节。 */
export type AssetPackageFileContent =
  | { kind: 'text'; value: string }
  | { kind: 'binary'; value: Uint8Array }

export type AssetContentStatus = 'idle' | 'loading' | 'saving' | 'ready' | 'missing' | 'error'

export interface AssetRuntimeState {
  contentStatus: AssetContentStatus
  errorMessage?: string
}

export interface AssetMetaFile {
  kind: 'asset'
  schemaVersion: 1
  id: string
  name: string
  parentDirectoryId: string
  createdAt: string
  updatedAt: string
  family: AssetFamilyId
  format: AssetFormatId
  content: AssetContentMeta
  metadata?: Record<string, unknown>
}

export interface UnsupportedAssetMeta {
  kind: 'unsupported'
  meta: AssetMetaFile
  reason: 'family_not_registered' | 'format_not_registered'
}

/** Runtime representation of a persisted asset whose format is not installed. */
export interface UnsupportedLibraryAsset extends LibraryAssetBase {
  unsupported: true
  reason: UnsupportedAssetMeta['reason']
  meta: AssetMetaFile
}

export type AssetRecoveryErrorCode =
  | 'meta_invalid'
  | 'meta_id_mismatch'
  | 'family_format_mismatch'
  | 'storage_kind_mismatch'
  | 'content_extension_mismatch'
  | 'content_meta_invalid'
  | 'metadata_invalid'

/** Runtime representation of a persisted asset whose registered definition rejected its metadata. */
export interface InvalidLibraryAsset extends LibraryAssetBase {
  invalid: true
  reason: 'invalid_meta'
  errorCode: AssetRecoveryErrorCode
  errorMessage: string
  /** Valid envelope when the family definition was reached successfully. */
  meta: AssetMetaFile | null
  /** Original parsed or unparsed value, retained for diagnostics and recovery. */
  rawMeta: unknown
  contentExists: boolean
}

export type AssetRecoveryResult =
  | { status: 'supported'; asset: UnifiedLibraryAssetData }
  | { status: 'unsupported'; asset: UnsupportedLibraryAsset }
  | { status: 'invalid'; asset: InvalidLibraryAsset }

export type MediaLibraryAssetData = UnifiedMediaItemData

export type UnifiedLibraryAssetData =
  | MediaLibraryAssetData
  | TextLibraryAssetData
  | FontLibraryAssetData
  | BinaryLibraryAssetData
  | UnsupportedLibraryAsset
  | InvalidLibraryAsset

export type NameNormalizationResult =
  | { ok: true; normalizedName: string }
  | { ok: false; error: string; code: string }

export type AssetNameUpdateResult = { ok: true } | { ok: false; error: string; code: string }

export type AssetRenameResult = { success: true } | { success: false; error: string; code: string }

export type AssetCapability =
  | 'preview.text'
  | 'preview.font'
  | 'preview.media'
  | 'edit.text'
  | 'timeline.visual'
  | 'timeline.audio'
  | 'package.file'

export interface AssetContentContext {
  projectId: string
  workspaceKey: string | null
  signal?: AbortSignal
  assertActive(): void
}

export interface AssetContentRepository<TAsset extends LibraryAssetBase = LibraryAssetBase> {
  read(asset: TAsset, context: AssetContentContext): Promise<AssetContent>
  write(asset: TAsset, content: AssetContent, context: AssetContentContext): Promise<void>
  delete(asset: TAsset, context: AssetContentContext): Promise<void>
}

export interface AssetCapabilityAdapter<TAsset extends LibraryAssetBase = LibraryAssetBase> {
  supports(asset: TAsset): boolean
}

export interface AssetPreviewAdapter<TAsset extends LibraryAssetBase = LibraryAssetBase>
  extends AssetCapabilityAdapter<TAsset> {
  kind: 'text' | 'font' | 'media' | 'binary'
}

export interface AssetPackageFileAdapter<TAsset extends LibraryAssetBase = LibraryAssetBase>
  extends AssetCapabilityAdapter<TAsset> {
  read(asset: TAsset, context: AssetContentContext): Promise<AssetPackageFileContent>
}

export interface AssetTimelineAdapter<TAsset extends LibraryAssetBase = LibraryAssetBase>
  extends AssetCapabilityAdapter<TAsset> {
  kind: 'visual' | 'audio'
}

export interface AssetCapabilityAdapters<TAsset extends LibraryAssetBase = LibraryAssetBase> {
  preview?: AssetPreviewAdapter<TAsset>
  textEditor?: AssetCapabilityAdapter<TAsset>
  timeline?: {
    visual?: AssetTimelineAdapter<TAsset>
    audio?: AssetTimelineAdapter<TAsset>
  }
  packageFile?: AssetPackageFileAdapter<TAsset>
}

export interface AssetFileInput {
  file: File
  familyHint?: AssetFamily
  /** 宿主可在 SVG 栅格化分配画布前检查额外内存。 */
  checkImageSize?(width: number, height: number): void
  readPrefix(length: number): Promise<Uint8Array>
  readBytes(): Promise<Uint8Array>
  signal?: AbortSignal
}

export interface AssetFormatDefinition {
  capabilities: readonly AssetCapability[]
  id: AssetFormatId
  family: AssetFamily
  extensions: readonly string[]
  mimeTypes?: readonly string[]
  maxBytes?: number
  sniff?(prefix: Uint8Array): boolean
  validateImport?(input: AssetFileInput): Promise<void>
  readMetadata?(input: AssetFileInput): Promise<Record<string, unknown>>
}

export interface ResolvedAssetType {
  family: AssetFamilyDefinition
  format: AssetFormatDefinition
}

export type AssetResolveResult =
  | { status: 'resolved'; value: ResolvedAssetType }
  | { status: 'unsupported'; reason: string }
  | { status: 'ambiguous'; candidates: ResolvedAssetType[] }

export interface AssetCreateInput {
  id: string
  name: string
  parentDirectoryId: string
  format: AssetFormatDefinition
  content: AssetContentMeta
  metadata?: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export interface AssetImportInput extends AssetFileInput {
  targetDirectoryId: string
  projectId: string
  format: AssetFormatDefinition
}

export interface AssetFamilyDefinition<TAsset extends LibraryAssetBase = LibraryAssetBase> {
  family: AssetFamily
  storage: AssetStorageKind
  formats: readonly AssetFormatDefinition[]

  createAsset(input: AssetCreateInput): TAsset
  hydrateAsset(meta: AssetMetaFile): TAsset
  parseMetadata(value: unknown): Record<string, unknown> | undefined
  serializeMeta(asset: TAsset): AssetMetaFile

  importFile?(input: AssetImportInput): Promise<{
    content: AssetContent
    metadata?: Record<string, unknown>
  }>

  contentRepository: AssetContentRepository<TAsset>
  adapters: AssetCapabilityAdapters<TAsset>
}

export function isMediaAsset(
  asset: UnifiedLibraryAssetData | null | undefined,
): asset is MediaLibraryAssetData {
  return asset?.family === 'media' && !('unsupported' in asset) && !('invalid' in asset)
}

export function isTextAsset(
  asset: UnifiedLibraryAssetData | null | undefined,
): asset is TextLibraryAssetData {
  return asset?.family === 'text' && !('unsupported' in asset) && !('invalid' in asset)
}

export function isFontAsset(
  asset: UnifiedLibraryAssetData | null | undefined,
): asset is FontLibraryAssetData {
  return asset?.family === 'font' && !('unsupported' in asset) && !('invalid' in asset)
}

export function isBinaryAsset(
  asset: UnifiedLibraryAssetData | null | undefined,
): asset is BinaryLibraryAssetData {
  return asset?.family === 'binary' && !('unsupported' in asset) && !('invalid' in asset)
}

export function isUnsupportedAsset(
  asset: UnifiedLibraryAssetData | null | undefined,
): asset is UnsupportedLibraryAsset {
  return Boolean(asset && 'unsupported' in asset)
}

export function isInvalidAsset(
  asset: UnifiedLibraryAssetData | null | undefined,
): asset is InvalidLibraryAsset {
  return Boolean(asset && 'invalid' in asset)
}

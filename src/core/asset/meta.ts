import type {
  AssetFormatId,
  AssetMetaFile,
  AssetRecoveryErrorCode,
  ResolvedAssetType,
  UnsupportedAssetMeta,
} from './types'
import type { AssetRegistry } from './registry'
import { normalizeAssetExtension } from './registry'

export const ASSET_META_SCHEMA_VERSION = 1

export class AssetMetaValidationError extends Error {
  constructor(public readonly code: AssetRecoveryErrorCode, message: string) {
    super(message)
    this.name = 'AssetMetaValidationError'
  }
}

export type ResolvedAssetMeta =
  | { kind: 'supported'; meta: AssetMetaFile; resolved: ResolvedAssetType }
  | UnsupportedAssetMeta
  | { kind: 'invalid'; meta: AssetMetaFile; code: AssetRecoveryErrorCode; message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isValidExtension(value: unknown): value is string {
  return typeof value === 'string' && (value === '' || /^\.[a-z0-9]+$/.test(value))
}

function isContentMeta(value: unknown): value is AssetMetaFile['content'] {
  if (!isRecord(value)) return false
  return (
    (value.storageKind === 'text' || value.storageKind === 'binary') &&
    isValidExtension(value.extension) &&
    (value.mimeType === undefined || (typeof value.mimeType === 'string' && value.mimeType.length > 0)) &&
    typeof value.byteLength === 'number' &&
    Number.isSafeInteger(value.byteLength) &&
    value.byteLength >= 0 &&
    (value.contentSha256 === undefined || /^[a-f0-9]{64}$/i.test(String(value.contentSha256)))
  )
}

export function isAssetMetaFileValue(value: unknown): value is AssetMetaFile {
  if (!isRecord(value)) return false
  return (
    value.kind === 'asset' &&
    value.schemaVersion === ASSET_META_SCHEMA_VERSION &&
    isNonEmptyString(value.id) &&
    typeof value.name === 'string' &&
    typeof value.parentDirectoryId === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string' &&
    isNonEmptyString(value.family) &&
    isNonEmptyString(value.format) &&
    isContentMeta(value.content) &&
    (value.metadata === undefined || isRecord(value.metadata))
  )
}

export function parseAssetMetaFile(value: unknown): AssetMetaFile {
  if (!isAssetMetaFileValue(value)) {
    throw new AssetMetaValidationError('meta_invalid', '资产 Meta 文件格式无效')
  }
  return value
}

function invalidMeta(
  meta: AssetMetaFile,
  code: AssetRecoveryErrorCode,
  message: string,
): ResolvedAssetMeta {
  return { kind: 'invalid', meta, code, message }
}

export function resolveAssetMeta(meta: AssetMetaFile, registry: AssetRegistry): ResolvedAssetMeta {
  const family = registry.getFamily(meta.family)
  if (!family) return { kind: 'unsupported', meta, reason: 'family_not_registered' }

  const resolved = registry.getFormat(meta.format)
  if (!resolved) return { kind: 'unsupported', meta, reason: 'format_not_registered' }
  if (resolved.family.family !== meta.family || resolved.format.family !== meta.family) {
    return invalidMeta(meta, 'family_format_mismatch', '资产 Family 与 Format 不一致')
  }
  if (meta.content.storageKind !== family.storage) {
    return invalidMeta(meta, 'storage_kind_mismatch', '资产正文存储类型与 Family 不一致')
  }

  const extension = normalizeAssetExtension(meta.content.extension)
  const supportedExtensions = resolved.format.extensions.map(normalizeAssetExtension)
  if (!supportedExtensions.includes(extension)) {
    return invalidMeta(meta, 'content_extension_mismatch', '资产正文扩展名与注册 Format 不一致')
  }
  if (
    meta.content.contentSha256 !== undefined &&
    !/^[a-f0-9]{64}$/i.test(meta.content.contentSha256)
  ) {
    return invalidMeta(meta, 'content_meta_invalid', '资产内容 hash 无效')
  }

  if (meta.metadata !== undefined) {
    try {
      family.parseMetadata(meta.metadata)
    } catch (error) {
      return invalidMeta(
        meta,
        'metadata_invalid',
        error instanceof Error ? error.message : '资产 metadata 无效',
      )
    }
  }

  return { kind: 'supported', meta, resolved }
}

export function createAssetMetaFile(input: {
  id: string
  name: string
  parentDirectoryId: string
  createdAt: string
  updatedAt: string
  family: string
  format: AssetFormatId
  content: AssetMetaFile['content']
  metadata?: Record<string, unknown>
}): AssetMetaFile {
  return {
    kind: 'asset',
    schemaVersion: ASSET_META_SCHEMA_VERSION,
    id: input.id,
    name: input.name,
    parentDirectoryId: input.parentDirectoryId,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    family: input.family,
    format: input.format,
    content: { ...input.content },
    ...(input.metadata ? { metadata: input.metadata } : {}),
  }
}

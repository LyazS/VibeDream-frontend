import type { UnifiedMediaItemData } from '@/core/mediaitem/types'
import type { TextLibraryAssetData } from '@/core/text-assets/types'

export type AssetKind = 'media' | 'text'

export interface LibraryAssetBase {
  id: string
  assetKind: AssetKind
  name: string
  createdAt: string
  updatedAt: string
  parentDirectoryId: string
}

export type MediaLibraryAssetData = UnifiedMediaItemData

export type UnifiedLibraryAssetData = MediaLibraryAssetData | TextLibraryAssetData

export type NameNormalizationResult =
  | { ok: true; normalizedName: string }
  | { ok: false; error: string; code: string }

export type AssetNameUpdateResult = { ok: true } | { ok: false; error: string; code: string }

export type AssetRenameResult = { success: true } | { success: false; error: string; code: string }

export interface AssetKindHandler {
  normalizeName?: (asset: UnifiedLibraryAssetData, input: string) => NameNormalizationResult
  cleanupRuntime?: (asset: UnifiedLibraryAssetData) => Promise<void>
}

export function isMediaAsset(
  asset: UnifiedLibraryAssetData | null | undefined,
): asset is MediaLibraryAssetData {
  return asset?.assetKind === 'media'
}

export function isTextAsset(
  asset: UnifiedLibraryAssetData | null | undefined,
): asset is TextLibraryAssetData {
  return asset?.assetKind === 'text'
}

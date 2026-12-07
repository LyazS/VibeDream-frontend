import type { AssetCapability, LibraryAssetBase } from './types'
import { assetRegistry } from './registryInstance'

export { createAssetRegistry, assetRegistry } from './registryInstance'

export function supportsAssetCapability(
  asset: LibraryAssetBase,
  capability: AssetCapability,
): boolean {
  return assetRegistry.supports(asset, capability)
}

export { AssetRegistry } from './registry'
export { AssetStorageService, assetStorageService } from './storage'
export { AssetRuntimeStore, assetRuntimeStore } from './runtimeStore'
export { AssetPersistenceService, assetPersistenceService } from './persistence'
export type * from './types'
export * from './meta'
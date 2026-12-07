import { AssetRegistry } from './registry'
import { createTextFamilyDefinition } from './families/text'
import { createMediaFamilyDefinition } from './families/media'
import { createFontFamilyDefinition } from './families/font'
import { createBinaryFamilyDefinition } from './families/binary'

export function createAssetRegistry(): AssetRegistry {
  const registry = new AssetRegistry()
  registry.registerFamily(createTextFamilyDefinition())
  registry.registerFamily(createMediaFamilyDefinition())
  registry.registerFamily(createFontFamilyDefinition())
  registry.registerFamily(createBinaryFamilyDefinition())
  return registry
}

/** 应用共享的资产注册表。所有加载、持久化和消费方使用同一实例。 */
export const assetRegistry = createAssetRegistry()
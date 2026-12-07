import {
  isTextAsset,
  type AssetPackageFileContent,
  type UnifiedLibraryAssetData,
} from '@/core/asset/types'
import { assetRegistry } from '@/core/asset/registryInstance'
import type { DisplayItem, VirtualDirectory } from '@/core/directory/types'
import { parseCustomEffectConfig } from './config'
import { validatePackageHostIo } from './packageValidation'
import {
  CUSTOM_EFFECT_DIRECTORY_TYPE,
  type CustomEffectConfig,
  type CustomEffectPackage,
} from './types'

/**
 * 效果包组装需要的最小虚拟目录/资产访问接口。
 *
 * 生产环境由 UnifiedDirectoryModule、AssetModule 和统一资产 Registry 提供；
 * 测试可以直接注入内存实现，不依赖文件系统。
 */
export interface CustomEffectDirectorySource {
  getDirectory(directoryId: string): VirtualDirectory | undefined
  getDirectoryContent(directoryId: string): DisplayItem[]
  getAsset(assetId: string): UnifiedLibraryAssetData | undefined
  readPackageFile(assetId: string): Promise<AssetPackageFileContent>
}

function assertPathSegment(name: string, label: string): void {
  if (!name || name === '.' || name === '..') {
    throw new Error(`${label} 名称无效: ${name}`)
  }
  if (name.includes('/') || name.includes('\\') || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error(`${label} 名称不能包含路径分隔符或控制字符: ${name}`)
  }
}

function joinPackagePath(prefix: string, name: string): string {
  return prefix ? `${prefix}/${name}` : name
}

function sortContent(items: DisplayItem[]): DisplayItem[] {
  return [...items].sort((left, right) => {
    if (left.type !== right.type) return left.type === 'directory' ? -1 : 1
    return left.id.localeCompare(right.id)
  })
}

/**
 * 收集虚拟目录树中的资产元数据，不读取正文。
 *
 * 根目录本身不参与路径拼接，子目录名称参与相对路径。目录循环、归属不一致、
 * 路径冲突会在读取任何正文前报告。
 */
function collectPackageAssets(
  rootDirectoryId: string,
  source: CustomEffectDirectorySource,
): Map<string, UnifiedLibraryAssetData> {
  const assets = new Map<string, UnifiedLibraryAssetData>()
  const visitedDirectories = new Set<string>()

  function visit(directoryId: string, relativeDirectory: string): void {
    if (visitedDirectories.has(directoryId)) {
      throw new Error(`效果包目录树存在循环引用: ${directoryId}`)
    }
    visitedDirectories.add(directoryId)

    const directory = source.getDirectory(directoryId)
    if (!directory) {
      throw new Error(`效果包子目录不存在: ${directoryId}`)
    }

    for (const item of sortContent(source.getDirectoryContent(directoryId))) {
      if (item.type === 'directory') {
        const child = source.getDirectory(item.id)
        if (!child) {
          throw new Error(`效果包子目录不存在: ${item.id}`)
        }
        if (child.parentId !== directoryId) {
          throw new Error(`效果包子目录归属不一致: ${child.name}`)
        }
        assertPathSegment(child.name, '效果包子目录')
        visit(child.id, joinPackagePath(relativeDirectory, child.name))
        continue
      }

      const asset = source.getAsset(item.id)
      if (!asset) {
        throw new Error(`效果包资产不存在: ${item.id}`)
      }
      if (asset.parentDirectoryId !== directoryId) {
        throw new Error(`效果包资产归属不一致: ${asset.name}`)
      }
      assertPathSegment(asset.name, '效果包资产')
      const relativePath = joinPackagePath(relativeDirectory, asset.name)
      if (assets.has(relativePath)) {
        throw new Error(`效果包内存在重复路径: ${relativePath}`)
      }
      assets.set(relativePath, asset)
    }
  }

  visit(rootDirectoryId, '')
  return assets
}

function assertCustomEffectRoot(
  rootDirectoryId: string,
  source: CustomEffectDirectorySource,
): void {
  const root = source.getDirectory(rootDirectoryId)
  if (!root) {
    throw new Error(`效果包根目录不存在: ${rootDirectoryId}`)
  }
  if (root.type !== CUSTOM_EFFECT_DIRECTORY_TYPE) {
    throw new Error(`目录不是 custom-effect 效果包: ${rootDirectoryId}`)
  }
}

async function readTextPackageFile(
  asset: UnifiedLibraryAssetData,
  source: CustomEffectDirectorySource,
  relativePath: string,
): Promise<string> {
  if (!assetRegistry.supports(asset, 'package.file')) {
    throw new Error(`效果包清单文件类型不支持: ${relativePath}`)
  }
  const content = await source.readPackageFile(asset.id)
  if (content.kind !== 'text') {
    throw new Error(`效果包清单文件必须是文本: ${relativePath}`)
  }
  return content.value
}

async function readPackageConfig(
  assets: Map<string, UnifiedLibraryAssetData>,
  source: CustomEffectDirectorySource,
): Promise<{ configSource: string; config: CustomEffectConfig }> {
  const configAsset = assets.get('config.json')
  if (!configAsset) {
    throw new Error('效果包缺少 config.json')
  }
  if (!isTextAsset(configAsset)) {
    throw new Error('效果包 config.json 必须是文本资产')
  }

  const configSource = await readTextPackageFile(configAsset, source, 'config.json')
  return { configSource, config: parseCustomEffectConfig(configSource) }
}

/** 只遍历目录并读取 config.json，不加载清单文件正文。 */
export async function readCustomEffectConfig(
  rootDirectoryId: string,
  source: CustomEffectDirectorySource,
): Promise<CustomEffectConfig> {
  assertCustomEffectRoot(rootDirectoryId, source)
  const assets = collectPackageAssets(rootDirectoryId, source)
  const { config } = await readPackageConfig(assets, source)
  return config
}

/**
 * 以 custom-effect 根目录为起点组装效果包。
 *
 * - `config.json` 始终加载。
 * - 只加载 `config.files` 清单内文件，未声明资产不会读取正文。
 * - 目录元数据仍会完整遍历，用于路径校验和版本计算。
 */
export async function assembleEffectPackage(
  rootDirectoryId: string,
  source: CustomEffectDirectorySource,
): Promise<CustomEffectPackage> {
  assertCustomEffectRoot(rootDirectoryId, source)
  const assets = collectPackageAssets(rootDirectoryId, source)
  const { configSource, config } = await readPackageConfig(assets, source)
  const files: Record<string, string | Uint8Array> = { 'config.json': configSource }

  for (const relativePath of config.files) {
    if (relativePath === 'config.json') continue
    const asset = assets.get(relativePath)
    if (!asset) {
      throw new Error(`效果包清单文件不存在: ${relativePath}`)
    }
    if (!assetRegistry.supports(asset, 'package.file')) {
      throw new Error(`效果包清单文件类型不支持: ${relativePath}`)
    }

    const content = await source.readPackageFile(asset.id)
    files[relativePath] = content.kind === 'text' ? content.value : content.value
  }

  if (files[config.entry] === undefined) {
    throw new Error(`效果包缺少 Lua 入口: ${config.entry}`)
  }

  const effectPackage: CustomEffectPackage = {
    directoryId: rootDirectoryId,
    config,
    files,
  }
  validatePackageHostIo(effectPackage)
  return effectPackage
}
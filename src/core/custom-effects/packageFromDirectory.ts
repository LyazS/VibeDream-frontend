import {
  isTextAsset,
  type AssetPackageFileContent,
  type UnifiedLibraryAssetData,
} from '@/core/asset/types'
import { assetRegistry } from '@/core/asset/registryInstance'
import type { DisplayItem, VirtualDirectory } from '@/core/directory/types'
import { parseCustomEffectConfig } from './config'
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
  readPackageFile(assetId: string, signal?: AbortSignal): Promise<AssetPackageFileContent>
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

function packagePath(id: string, source: CustomEffectDirectorySource): string {
  const segments: string[] = []
  const visited = new Set<string>()
  let directory = source.getDirectory(id)
  while (directory && !visited.has(directory.id)) {
    visited.add(directory.id)
    if (directory.parentId || directory.id === id) segments.unshift(directory.name)
    directory = directory.parentId ? source.getDirectory(directory.parentId) : undefined
  }
  return '/' + segments.join('/')
}

async function readFile(
  asset: UnifiedLibraryAssetData,
  path: string,
  source: CustomEffectDirectorySource,
  signal?: AbortSignal,
): Promise<string | Uint8Array> {
  signal?.throwIfAborted()
  if (!assetRegistry.supports(asset, 'package.file')) {
    throw new Error(`效果包清单文件类型不支持: ${path}`)
  }
  const script = path.endsWith('.js')
  if (script && (!isTextAsset(asset) || asset.format !== 'text.js' || asset.ext !== '.js')) {
    throw new Error(`JavaScript 模块必须是 text.js 文本资产: ${path}`)
  }
  try {
    const content = await source.readPackageFile(asset.id, signal)
    if ((script || path === 'config.json') && content.kind !== 'text') {
      throw new Error('必须是文本')
    }
    return content.value
  } catch (error) {
    throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// 正文保存会替换 content 并更新 updatedAt。异步读取前记录版本，完成时再按路径
// 核对，避免重命名、替换或编辑文件期间读到跨版本的清单和源码。
async function readSnapshot(
  directoryId: string,
  source: CustomEffectDirectorySource,
  configOnly: boolean,
  signal?: AbortSignal,
): Promise<CustomEffectPackage> {
  signal?.throwIfAborted()
  assertCustomEffectRoot(directoryId, source)
  const directoryPath = packagePath(directoryId, source)
  try {
    const assets = collectPackageAssets(directoryId, source)
    const versions = new Map(
      Array.from(assets, ([path, asset]) => [
        path,
        { id: asset.id, updatedAt: asset.updatedAt, content: asset.content, format: asset.format },
      ]),
    )
    const configAsset = assets.get('config.json')
    if (!configAsset) throw new Error('效果包缺少 config.json')
    if (!isTextAsset(configAsset)) throw new Error('效果包 config.json 必须是文本资产')
    const configSource = await readFile(configAsset, 'config.json', source, signal)
    signal?.throwIfAborted()
    if (typeof configSource !== 'string') throw new Error('config.json 必须是文本')
    const config = parseCustomEffectConfig(configSource)
    const files: CustomEffectPackage['files'] = Object.create(null)
    files['config.json'] = configSource
    if (!configOnly) {
      for (const path of config.files) {
        const asset = assets.get(path)
        if (!asset) throw new Error(`效果包清单文件不存在: ${path}`)
        files[path] = await readFile(asset, path, source, signal)
      }
    }
    signal?.throwIfAborted()
    const current = collectPackageAssets(directoryId, source)
    for (const path of Object.keys(files)) {
      const before = versions.get(path)
      const now = current.get(path)
      if (
        !now ||
        !before ||
        now.id !== before.id ||
        now.updatedAt !== before.updatedAt ||
        now.format !== before.format ||
        now.content !== before.content
      ) {
        throw new Error(`效果包读取期间文件发生变化，请重新编译: ${path}`)
      }
    }
    return { directoryId, directoryPath, config, files: Object.freeze(files) }
  } catch (error) {
    signal?.throwIfAborted()
    throw new Error(`${directoryPath} · ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 参数面板只读清单，不加载脚本、着色器及其他资源正文。 */
export async function readCustomEffectConfig(
  rootDirectoryId: string,
  source: CustomEffectDirectorySource,
  signal?: AbortSignal,
): Promise<CustomEffectConfig> {
  return (await readSnapshot(rootDirectoryId, source, true, signal)).config
}

export function assembleEffectPackage(
  rootDirectoryId: string,
  source: CustomEffectDirectorySource,
  signal?: AbortSignal,
): Promise<CustomEffectPackage> {
  return readSnapshot(rootDirectoryId, source, false, signal)
}

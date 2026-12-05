import { isTextAsset, type UnifiedLibraryAssetData } from '@/core/asset/types'
import type { DisplayItem, VirtualDirectory } from '@/core/directory/types'
import { parseCustomEffectConfig } from './config'
import { validatePackageHostIo } from './packageValidation'
import { CUSTOM_EFFECT_DIRECTORY_TYPE, type CustomEffectPackage } from './types'

/**
 * 效果包组装需要的最小虚拟目录/资产访问接口。
 *
 * 生产环境由 UnifiedDirectoryModule、AssetModule 和 TextAssetModule 提供；
 * 测试可以直接注入内存实现，不依赖文件系统。
 */
export interface CustomEffectDirectorySource {
  getDirectory(directoryId: string): VirtualDirectory | undefined
  getDirectoryContent(directoryId: string): DisplayItem[]
  getAsset(assetId: string): UnifiedLibraryAssetData | undefined
  readTextAsset(assetId: string): Promise<string>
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
 * 以 custom-effect 根目录为起点递归遍历虚拟目录树，按相对路径组装效果包。
 *
 * - 根目录本身不参与路径拼接。
 * - 子目录名称参与相对路径。
 * - 首版只接受文本资产；二进制资源留待后续阶段。
 * - `config.json` 必须存在，`entry` 指向的 Lua 文件必须存在。
 */
export async function assembleEffectPackage(
  rootDirectoryId: string,
  source: CustomEffectDirectorySource,
): Promise<CustomEffectPackage> {
  const root = source.getDirectory(rootDirectoryId)
  if (!root) {
    throw new Error(`效果包根目录不存在: ${rootDirectoryId}`)
  }
  if (root.type !== CUSTOM_EFFECT_DIRECTORY_TYPE) {
    throw new Error(`目录不是 custom-effect 效果包: ${rootDirectoryId}`)
  }

  const files: Record<string, string> = {}
  const visitedDirectories = new Set<string>()

  async function visit(directoryId: string, relativeDirectory: string): Promise<void> {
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
        await visit(child.id, joinPackagePath(relativeDirectory, child.name))
        continue
      }

      const asset = source.getAsset(item.id)
      if (!asset) {
        throw new Error(`效果包资产不存在: ${item.id}`)
      }
      if (asset.parentDirectoryId !== directoryId) {
        throw new Error(`效果包资产归属不一致: ${asset.name}`)
      }
      if (!isTextAsset(asset)) {
        throw new Error(`首版效果包只支持文本资产: ${asset.name}`)
      }
      assertPathSegment(asset.name, '效果包资产')
      const relativePath = joinPackagePath(relativeDirectory, asset.name)
      if (files[relativePath] !== undefined) {
        throw new Error(`效果包内存在重复路径: ${relativePath}`)
      }
      files[relativePath] = await source.readTextAsset(asset.id)
    }
  }

  await visit(rootDirectoryId, '')

  const configSource = files['config.json']
  if (configSource === undefined) {
    throw new Error('效果包缺少 config.json')
  }

  const config = parseCustomEffectConfig(configSource)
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

/**
 * 计算目录树与资产元数据版本。
 *
 * 每次读取正文代价较高，因此版本只使用目录关系、资产名称和 updatedAt。
 * 任一文件保存后 TextAssetModule 会更新 updatedAt，效果实例据此重新编译。
 */
export function computeCustomEffectPackageVersion(
  rootDirectoryId: string,
  source: CustomEffectDirectorySource,
): string {
  const parts: string[] = []
  const visitedDirectories = new Set<string>()

  function visit(directoryId: string, relativeDirectory: string): void {
    if (visitedDirectories.has(directoryId)) {
      parts.push(`cycle:${directoryId}`)
      return
    }
    visitedDirectories.add(directoryId)

    const directory = source.getDirectory(directoryId)
    if (!directory) {
      parts.push(`missing-directory:${directoryId}`)
      return
    }
    parts.push(
      `directory:${directory.id}:${directory.name}:${directory.parentId ?? ''}:${relativeDirectory}`,
    )

    for (const item of sortContent(source.getDirectoryContent(directoryId))) {
      if (item.type === 'directory') {
        const child = source.getDirectory(item.id)
        if (!child) {
          parts.push(`missing-directory:${item.id}`)
          continue
        }
        visit(child.id, joinPackagePath(relativeDirectory, child.name))
        continue
      }

      const asset = source.getAsset(item.id)
      if (!asset) {
        parts.push(`missing-asset:${item.id}`)
        continue
      }
      const updatedAt = isTextAsset(asset) ? asset.updatedAt : ''
      parts.push(`asset:${asset.id}:${asset.assetKind}:${asset.name}:${updatedAt}`)
    }
  }

  visit(rootDirectoryId, '')
  return parts.join('\n')
}

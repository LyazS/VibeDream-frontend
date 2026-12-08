/** 素材库目录遍历：glob / grep 共用的条目枚举。 */

import type { VirtualDirectory } from '@/core/directory/types'
import type { UnifiedLibraryAssetData } from '@/core/asset/types'
import { useUnifiedStore } from '@/core/unifiedStore'
import { formatDirectoryPath, getDirectoryOwner, type LibraryEntryOwner } from './libraryFileView'

export interface LibraryTraversalEntry {
  kind: 'file' | 'directory'
  path: string
  /** 相对于遍历起点的路径，不含前导 `/`。 */
  relativePath: string
  owner: LibraryEntryOwner
  directory?: VirtualDirectory
  asset?: UnifiedLibraryAssetData
}

export interface TraverseLibraryOptions {
  /** 返回 false 时不再进入该子目录。 */
  visit: (entry: LibraryTraversalEntry) => boolean | void
  shouldStop?: () => boolean
  maxDirectories?: number
}

export interface TraverseLibraryResult {
  scannedDirectories: number
  stopped: boolean
}

function joinRelative(prefix: string, name: string): string {
  return prefix ? `${prefix}/${name}` : name
}

/**
 * 从 rootDirectory 开始深度优先遍历。顺序按目录内容顺序，调用方自行排序。
 */
export function traverseLibraryDirectory(
  rootDirectory: VirtualDirectory,
  options: TraverseLibraryOptions,
): TraverseLibraryResult {
  const store = useUnifiedStore()
  const rootPath = formatDirectoryPath(rootDirectory.id)
  let scannedDirectories = 0
  let stopped = false

  const walk = (directory: VirtualDirectory, relativePrefix: string): void => {
    if (stopped || options.shouldStop?.()) {
      stopped = true
      return
    }
    scannedDirectories += 1
    if (options.maxDirectories !== undefined && scannedDirectories > options.maxDirectories) {
      stopped = true
      return
    }

    const contents = store.getDirectoryContent ? store.getDirectoryContent(directory.id) : []
    for (const item of contents) {
      if (stopped || options.shouldStop?.()) {
        stopped = true
        return
      }
      if (item.type === 'directory') {
        const child = store.getDirectory(item.id)
        if (!child) continue
        const relativePath = joinRelative(relativePrefix, child.name)
        const entry: LibraryTraversalEntry = {
          kind: 'directory',
          path: formatDirectoryPath(child.id),
          relativePath,
          owner: getDirectoryOwner(child.id),
          directory: child,
        }
        const descend = options.visit(entry)
        if (descend !== false) walk(child, relativePath)
        continue
      }

      const asset = store.getAsset(item.id)
      if (!asset) continue
      const parentPath = formatDirectoryPath(asset.parentDirectoryId)
      options.visit({
        kind: 'file',
        path: parentPath === '/' ? `/${asset.name}` : `${parentPath}/${asset.name}`,
        relativePath: joinRelative(relativePrefix, asset.name),
        owner: getDirectoryOwner(asset.parentDirectoryId),
        asset,
      })
    }
  }

  walk(rootDirectory, rootPath === '/' ? '' : rootPath.replace(/^\//, ''))
  return { scannedDirectories, stopped }
}

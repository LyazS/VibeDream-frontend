import type { VirtualDirectory } from './types'

export function buildCanonicalDirectoryPath(
  dirId: string,
  directories: ReadonlyMap<string, VirtualDirectory>,
): string | null {
  const pathParts: string[] = []
  const visited = new Set<string>()
  let currentId: string | null = dirId

  while (currentId !== null) {
    if (visited.has(currentId)) return null
    visited.add(currentId)

    const directory = directories.get(currentId)
    if (!directory) return null
    if (directory.parentId !== null) pathParts.unshift(directory.name)
    currentId = directory.parentId
  }

  return pathParts.length === 0 ? '/' : `/${pathParts.join('/')}/`
}

export type DirectoryLink = Pick<VirtualDirectory, 'name' | 'parentId'>

/** 目录对象可以原地移动、改名。保留当时的路径信息，并在提交前从目标一路核对到根。 */
export function captureDirectoryPaths(
  getDirectory: (id: string) => DirectoryLink | undefined,
  ids: Iterable<string>,
) {
  const links = new Map<string, DirectoryLink & { directory: DirectoryLink }>()
  for (const id of ids) {
    let current: string | null = id
    while (current !== null && !links.has(current)) {
      const directory = getDirectory(current)
      if (!directory) break
      links.set(current, { directory, name: directory.name, parentId: directory.parentId })
      current = directory.parentId
    }
  }
  return (id: string): boolean => {
    let current: string | null = id
    let remaining = links.size
    while (current !== null && remaining-- > 0) {
      const link = links.get(current)
      if (
        !link ||
        link.directory !== getDirectory(current) ||
        link.directory.name !== link.name ||
        link.directory.parentId !== link.parentId
      )
        return false
      current = link.parentId
    }
    return current === null
  }
}

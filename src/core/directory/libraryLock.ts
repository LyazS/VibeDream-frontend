import { withStorageLock } from '@/core/storage/withStorageLock'
import { getLibraryNameKey } from './libraryName'

export interface ProjectLibraryScope {
  workspaceKey?: string | null
  projectId: string
}

function projectLibraryKey(scope: ProjectLibraryScope): string {
  return JSON.stringify([scope.workspaceKey ?? '', scope.projectId])
}

export interface ProjectLibraryLockContext {
  scope: ProjectLibraryScope
  token: symbol
}

const activeLockTokens = new Map<string, symbol>()

/** Serialize library mutations within the current page and project. */
export function withProjectLibraryLock<T>(
  scope: ProjectLibraryScope,
  run: (context: ProjectLibraryLockContext) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const key = projectLibraryKey(scope)
  return withStorageLock(
    `project-library:${key}`,
    async () => {
      const context: ProjectLibraryLockContext = {
        scope: { projectId: scope.projectId, workspaceKey: scope.workspaceKey ?? null },
        token: Symbol('project-library-lock'),
      }
      activeLockTokens.set(key, context.token)
      try {
        return await run(context)
      } finally {
        if (activeLockTokens.get(key) === context.token) activeLockTokens.delete(key)
      }
    },
    signal,
  )
}

/** Validate that a context is the currently executing holder of the project library lock. */
export function isHoldingProjectLibraryLock(
  context: ProjectLibraryLockContext | null | undefined,
): boolean {
  return Boolean(
    context && activeLockTokens.get(projectLibraryKey(context.scope)) === context.token,
  )
}

type ReservedName = {
  name: string
  count: number
}

const reservedNames = new Map<string, Map<string, ReservedName>>()

function reservedGroupKey(projectId: string, parentDirectoryId: string): string {
  return JSON.stringify([projectId, parentDirectoryId])
}

function getReservedNames(projectId: string, parentDirectoryId: string) {
  return reservedNames.get(reservedGroupKey(projectId, parentDirectoryId))
}

/** Return names reserved by an asynchronous library mutation. */
export function getReservedLibraryNames(projectId: string, parentDirectoryId: string): string[] {
  return [...(getReservedNames(projectId, parentDirectoryId)?.values() ?? [])].map(
    (reservation) => reservation.name,
  )
}

/** Check whether an asynchronous library mutation has reserved this sibling name. */
export function isLibraryNameReserved(
  projectId: string,
  parentDirectoryId: string,
  name: string,
): boolean {
  return getReservedNames(projectId, parentDirectoryId)?.has(getLibraryNameKey(name)) ?? false
}

/** Reserve a sibling name until the returned release function is called. */
export function reserveLibraryName(
  projectId: string,
  parentDirectoryId: string,
  name: string,
): () => void {
  const groupKey = reservedGroupKey(projectId, parentDirectoryId)
  const nameKey = getLibraryNameKey(name)
  const group = reservedNames.get(groupKey) ?? new Map<string, ReservedName>()
  const current = group.get(nameKey)
  group.set(nameKey, {
    name: current?.name ?? name,
    count: (current?.count ?? 0) + 1,
  })
  reservedNames.set(groupKey, group)
  let released = false

  return () => {
    if (released) return
    released = true
    const currentGroup = reservedNames.get(groupKey)
    const currentReservation = currentGroup?.get(nameKey)
    if (!currentGroup || !currentReservation) return
    if (currentReservation.count <= 1) currentGroup.delete(nameKey)
    else currentGroup.set(nameKey, { ...currentReservation, count: currentReservation.count - 1 })
    if (currentGroup.size === 0) reservedNames.delete(groupKey)
  }
}

export async function withLibraryNameReservation<T>(
  projectId: string,
  parentDirectoryId: string,
  name: string,
  run: () => Promise<T>,
): Promise<T> {
  const release = reserveLibraryName(projectId, parentDirectoryId, name)
  try {
    return await run()
  } finally {
    release()
  }
}

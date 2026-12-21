import pLimit from 'p-limit'
import {
  allocateCopyName,
  allocateDirectoryCopyName,
  isValidLibraryDirectoryName,
} from '@/core/directory/libraryName'
import { getDirectoryPlanKey } from './DirectoryImportPlanBuilder'
import type {
  DirectoryImportOperations,
  DirectoryImportPlan,
  DirectoryImportSummary,
  ExternalMediaImportOptions,
  SkippedImportItem,
} from './types'

export async function executeDirectoryImportPlan(
  plan: DirectoryImportPlan,
  targetDirectoryId: string,
  operations: DirectoryImportOperations,
  options: ExternalMediaImportOptions = {},
): Promise<DirectoryImportSummary> {
  const skipped = [...plan.skipped]
  const directoryIdByPath = new Map<string, string>()
  const blockedDirectories = new Set<string>()

  if (!operations.getDirectory(targetDirectoryId)) {
    throw new Error('目标目录不存在，无法导入素材')
  }

  await operations.withLibraryLock(async () => {
    if (!operations.getDirectory(targetDirectoryId)) {
      throw new Error('目标目录不存在，无法导入素材')
    }

    options.onProgress?.({
      phase: 'creating-directories',
      current: 0,
      total: plan.directories.length,
    })

    let processedDirectories = 0
    for (const directory of plan.directories) {
      if (options.signal?.aborted) return

      const key = getDirectoryPlanKey(directory.sourceId, directory.relativePath)
      const parentPath = directory.relativePath.slice(0, -1)
      const parentKey = getDirectoryPlanKey(directory.sourceId, parentPath)
      const parentDirectoryId =
        parentPath.length === 0 ? targetDirectoryId : directoryIdByPath.get(parentKey)

      if (!parentDirectoryId || blockedDirectories.has(parentKey)) {
        blockedDirectories.add(key)
        skipped.push({
          sourceId: directory.sourceId,
          relativePath: directory.relativePath,
          reason: 'unreadable',
          message: '父目录创建失败',
        })
        processedDirectories += 1
        reportDirectoryProgress(options, processedDirectories, plan.directories.length)
        if (processedDirectories % 32 === 0) await yieldToBrowser()
        continue
      }

      const originalName = directory.relativePath[directory.relativePath.length - 1]
      if (!isValidLibraryDirectoryName(originalName)) {
        blockedDirectories.add(key)
        skipped.push({
          sourceId: directory.sourceId,
          relativePath: directory.relativePath,
          reason: 'invalid',
          message: '目录名称不合法',
        })
        processedDirectories += 1
        reportDirectoryProgress(options, processedDirectories, plan.directories.length)
        if (processedDirectories % 32 === 0) await yieldToBrowser()
        continue
      }

      const allocatedName = allocateDirectoryCopyName(
        originalName,
        new Set(operations.getSiblingItemNames(parentDirectoryId)),
      )
      const result = operations.createDirectory(allocatedName, parentDirectoryId)
      if (!result.success) {
        blockedDirectories.add(key)
        skipped.push({
          sourceId: directory.sourceId,
          relativePath: directory.relativePath,
          reason: 'invalid',
          message: result.error,
        })
        processedDirectories += 1
        reportDirectoryProgress(options, processedDirectories, plan.directories.length)
        if (processedDirectories % 32 === 0) await yieldToBrowser()
        continue
      }

      directoryIdByPath.set(key, result.directory.id)
      processedDirectories += 1
      reportDirectoryProgress(options, processedDirectories, plan.directories.length)
      if (processedDirectories % 32 === 0) await yieldToBrowser()
    }
  })

  if (options.signal?.aborted) {
    return createCancelledSummary(0, 0, [
      ...skipped,
      ...plan.files.map(({ sourceId, relativePath }) => ({
        sourceId,
        relativePath,
        reason: 'cancelled' as const,
      })),
    ])
  }

  const fileNames = preflightFileImportNames(plan, targetDirectoryId, operations, directoryIdByPath)
  options.onProgress?.({ phase: 'importing-files', current: 0, total: plan.files.length })
  const limit = pLimit(options.concurrency ?? 2)
  let started = 0
  let queued = 0

  await Promise.all(
    plan.files.map((plannedFile, fileIndex) =>
      limit(async () => {
        if (options.signal?.aborted) {
          skipped.push({
            sourceId: plannedFile.sourceId,
            relativePath: plannedFile.relativePath,
            reason: 'cancelled',
          })
          return
        }

        const parentPath = plannedFile.relativePath.slice(0, -1)
        const parentDirectoryId =
          parentPath.length === 0
            ? targetDirectoryId
            : directoryIdByPath.get(getDirectoryPlanKey(plannedFile.sourceId, parentPath))
        const allocatedName = fileNames.get(fileIndex)
        if (!parentDirectoryId || !allocatedName) {
          skipped.push({
            sourceId: plannedFile.sourceId,
            relativePath: plannedFile.relativePath,
            reason: 'unreadable',
            message: '目标目录或素材名称预检失败',
          })
          return
        }

        started += 1
        options.onProgress?.({
          phase: 'importing-files',
          current: started,
          total: plan.files.length,
        })

        try {
          await operations.importMedia(plannedFile.file, parentDirectoryId, allocatedName)
          queued += 1
        } catch (error) {
          skipped.push({
            sourceId: plannedFile.sourceId,
            relativePath: plannedFile.relativePath,
            reason: options.signal?.aborted ? 'cancelled' : 'failed',
            message: getErrorMessage(error),
          })
        }
      }),
    ),
  )

  return {
    queued,
    started,
    skipped,
    cancelled: options.signal?.aborted ?? false,
  }
}

function preflightFileImportNames(
  plan: DirectoryImportPlan,
  targetDirectoryId: string,
  operations: DirectoryImportOperations,
  directoryIdByPath: Map<string, string>,
): Map<number, string> {
  const fileNames = new Map<number, string>()
  const occupiedNamesByParent = new Map<string, Set<string>>()
  const targetNames = new Set(operations.getSiblingItemNames(targetDirectoryId))
  occupiedNamesByParent.set(targetDirectoryId, targetNames)

  for (const [fileIndex, plannedFile] of plan.files.entries()) {
    const parentPath = plannedFile.relativePath.slice(0, -1)
    const parentKey = getDirectoryPlanKey(plannedFile.sourceId, parentPath)
    const parentDirectoryId =
      parentPath.length === 0 ? targetDirectoryId : directoryIdByPath.get(parentKey)
    if (!parentDirectoryId) continue

    const occupiedNames = getOrCreateOccupiedNames(occupiedNamesByParent, parentDirectoryId)
    fileNames.set(fileIndex, allocateCopyName(plannedFile.file.name, occupiedNames))
  }

  return fileNames
}

function getOrCreateOccupiedNames(
  namesByParent: Map<string, Set<string>>,
  parentDirectoryId: string,
): Set<string> {
  let names = namesByParent.get(parentDirectoryId)
  if (!names) {
    names = new Set()
    namesByParent.set(parentDirectoryId, names)
  }
  return names
}

function createCancelledSummary(
  queued: number,
  started: number,
  skipped: SkippedImportItem[],
): DirectoryImportSummary {
  return { queued, started, skipped, cancelled: true }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '导入失败'
}

function reportDirectoryProgress(
  options: ExternalMediaImportOptions,
  current: number,
  total: number,
): void {
  options.onProgress?.({ phase: 'creating-directories', current, total })
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0))
}

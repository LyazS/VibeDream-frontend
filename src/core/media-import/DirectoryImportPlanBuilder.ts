import { skipScannedEntry } from './scanPolicy'
import { AssetImportError, createAssetFileInput } from '@/core/asset/registry'
import { assetRegistry } from '@/core/asset/registryInstance'
import { getMediaFormatCategory } from '@/core/asset/definitions/mediaFormats'
import type {
  DirectoryImportPlan,
  DiscoveredExternalEntries,
  PlannedDirectory,
  PlannedMediaFile,
} from './types'

const invalidDirectoryName = /[\\/\u0000-\u001f\u007f]/

export async function buildDirectoryImportPlan(
  discovered: DiscoveredExternalEntries,
  signal?: AbortSignal,
): Promise<DirectoryImportPlan> {
  const directories: PlannedDirectory[] = []
  const files: PlannedMediaFile[] = []
  const skipped = [...discovered.skipped]
  const directoryKeys = new Set<string>()

  for (const discoveredFile of discovered.files) {
    if (
      signal?.aborted ||
      (discoveredFile.relativePath.length > 1 && discoveredFile.relativePath.some(skipScannedEntry))
    ) {
      skipped.push({
        sourceId: discoveredFile.sourceId,
        relativePath: discoveredFile.relativePath,
        reason: signal?.aborted ? 'cancelled' : 'unsupported',
      })
      continue
    }
    const normalizedDirectoryPath = normalizeDirectoryPath(discoveredFile.relativePath.slice(0, -1))
    if (!normalizedDirectoryPath.ok) {
      skipped.push({
        sourceId: discoveredFile.sourceId,
        relativePath: discoveredFile.relativePath,
        reason: 'invalid',
        message: normalizedDirectoryPath.message,
      })
      continue
    }

    try {
      const resolved = await assetRegistry.resolveAndValidateFile({
        ...createAssetFileInput(discoveredFile.file, 'media'),
        signal,
      })
      const mediaType = getMediaFormatCategory(resolved.format.id)
      if (resolved.family.family !== 'media' || !mediaType) {
        throw new AssetImportError('unsupported_format', '文件不是媒体格式')
      }
      files.push({
        ...discoveredFile,
        relativePath: [...normalizedDirectoryPath.path, discoveredFile.file.name],
        mediaType,
      })
    } catch (error) {
      skipped.push({
        sourceId: discoveredFile.sourceId,
        relativePath: discoveredFile.relativePath,
        reason: signal?.aborted
          ? 'cancelled'
          : error instanceof AssetImportError && error.code === 'unsupported_format'
            ? 'unsupported'
            : 'invalid',
        message: error instanceof Error ? error.message : '文件校验失败',
      })
      continue
    }

    for (let depth = 1; depth <= normalizedDirectoryPath.path.length; depth += 1) {
      const relativePath = normalizedDirectoryPath.path.slice(0, depth)
      const key = getDirectoryPlanKey(discoveredFile.sourceId, relativePath)
      if (!directoryKeys.has(key)) {
        directoryKeys.add(key)
        directories.push({ sourceId: discoveredFile.sourceId, relativePath })
      }
    }
  }

  directories.sort(
    (left, right) =>
      left.relativePath.length - right.relativePath.length ||
      getSourceIndex(left.sourceId) - getSourceIndex(right.sourceId),
  )

  return {
    directories,
    files,
    skipped,
  }
}

export function getDirectoryPlanKey(sourceId: string, relativePath: string[]): string {
  return [sourceId, ...relativePath].join('\u0000')
}

function normalizeDirectoryPath(
  path: string[],
): { ok: true; path: string[] } | { ok: false; message: string } {
  const normalizedPath: string[] = []

  for (const name of path) {
    const normalizedName = name.trim().normalize('NFC')
    if (!normalizedName || normalizedName === '.' || normalizedName === '..') {
      return { ok: false, message: '目录名称不合法' }
    }
    if (invalidDirectoryName.test(normalizedName)) {
      return { ok: false, message: '目录名称包含非法字符' }
    }
    normalizedPath.push(normalizedName)
  }

  return { ok: true, path: normalizedPath }
}

function getSourceIndex(sourceId: string): number {
  const match = /^root-(\d+)$/.exec(sourceId)
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER
}

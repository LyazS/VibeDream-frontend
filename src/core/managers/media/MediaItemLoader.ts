import { assetPersistenceService, type InvalidAssetMetaRecord } from '@/core/asset/persistence'
import { assetRegistry } from '@/core/asset/registryInstance'
import { resolveAssetMeta } from '@/core/asset/meta'
import type {
  AssetContentMeta,
  AssetMetaFile,
  InvalidLibraryAsset,
  UnifiedLibraryAssetData,
  UnsupportedLibraryAsset,
} from '@/core/asset/types'
import { isMediaAsset } from '@/core/asset/types'
import { assetRuntimeStore } from '@/core/asset/runtimeStore'
import {
  createLinkedMediaReader,
  markLinkedMediaReadable,
  setLinkedMediaIssue,
} from '@/core/datasource/providers/linked-file/LinkedMediaReader'
import { withLinkedProjectLock } from '@/core/datasource/providers/linked-file/LinkedMediaBindings'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'

export class MediaItemLoader {
  async loadAssetsFromMeta(projectId: string): Promise<UnifiedLibraryAssetData[]> {
    if (!projectId) throw new Error('缺少工程 ID，无法加载素材')
    const context = assetPersistenceService.captureContext()
    if (context.projectId !== projectId) throw new Error('素材所属工程已切换')
    const scan = () => assetPersistenceService.scanProjectMeta(context)
    const scope = context.workspaceKey ? { projectId, workspaceKey: context.workspaceKey } : null
    const result = scope
      ? await withLinkedProjectLock(scope, async () => {
          const scanned = await scan()
          await assetPersistenceService
            .reconcileLinkedHandles(scope, context, scanned)
            .catch((error) => {
              console.warn('链接句柄回收将延后到下次打开工程', error)
            })
          return scanned
        })
      : await scan()
    context.assertActive()
    const linkedReader = scope ? createLinkedMediaReader(scope, fileSystemService) : undefined
    const assets: UnifiedLibraryAssetData[] = []

    for (const invalidMeta of result.invalidMetaFiles) {
      assets.push(await createInvalidAsset(invalidMeta, context))
    }

    for (const meta of result.metaFiles) {
      const resolved = resolveAssetMeta(meta, assetRegistry)
      if (resolved.kind === 'unsupported') {
        const unsupported: UnsupportedLibraryAsset = {
          id: meta.id,
          name: meta.name,
          parentDirectoryId: meta.parentDirectoryId,
          createdAt: meta.createdAt,
          updatedAt: meta.updatedAt,
          family: meta.family,
          format: meta.format,
          content: { ...meta.content },
          unsupported: true,
          reason: resolved.reason,
          meta,
        }
        assets.push(unsupported)
        continue
      }
      if (resolved.kind === 'invalid') {
        assets.push(
          await createInvalidAsset(
            {
              path: `${meta.id}.meta`,
              id: meta.id,
              rawMeta: meta,
              errorCode: resolved.code,
              errorMessage: resolved.message,
            },
            context,
            meta,
          ),
        )
        continue
      }

      let asset: UnifiedLibraryAssetData
      try {
        asset = resolved.resolved.family.hydrateAsset(meta) as UnifiedLibraryAssetData
      } catch (error) {
        assets.push(
          await createInvalidAsset(
            {
              path: `${meta.id}.meta`,
              id: meta.id,
              rawMeta: meta,
              errorCode: 'metadata_invalid',
              errorMessage: error instanceof Error ? error.message : '资产 metadata 无效',
            },
            context,
            meta,
          ),
        )
        continue
      }

      const hasLinkedContent = isLinkedMeta(meta)
      const contentExists = hasLinkedContent || (await assetPersistenceService.contentExists(asset))
      if (!contentExists) {
        assetRuntimeStore.setStatus(asset.id, 'missing', '正文文件缺失')
        if (isMediaAsset(asset)) asset.mediaStatus = 'missing'
      }

      if (isMediaAsset(asset)) {
        if (asset.source.type === 'linked-file') {
          try {
            const file = await assetPersistenceService.loadMediaFile(asset, {
              linkedReader,
              context,
            })
            markLinkedMediaReadable(asset, file)
          } catch (error) {
            setLinkedMediaIssue(asset, error)
          }
        } else if (asset.mediaStatus === 'ready' && !contentExists) {
          asset.mediaStatus = 'missing'
        }
      }
      context.assertActive()
      assets.push(asset)
    }

    return assets
  }
}

async function createInvalidAsset(
  record: InvalidAssetMetaRecord,
  context: ReturnType<typeof assetPersistenceService.captureContext>,
  meta?: AssetMetaFile,
): Promise<InvalidLibraryAsset> {
  const raw = isRecord(record.rawMeta) ? record.rawMeta : {}
  const content = getContentMeta(meta?.content ?? raw.content)
  const asset: InvalidLibraryAsset = {
    id: record.id,
    name: meta?.name ?? getString(raw.name) ?? record.id,
    parentDirectoryId: meta?.parentDirectoryId ?? getString(raw.parentDirectoryId) ?? '',
    createdAt: meta?.createdAt ?? getString(raw.createdAt) ?? '',
    updatedAt: meta?.updatedAt ?? getString(raw.updatedAt) ?? '',
    family: meta?.family ?? getString(raw.family) ?? 'unknown',
    format: meta?.format ?? getString(raw.format) ?? 'unknown',
    content,
    invalid: true,
    reason: 'invalid_meta',
    errorCode: record.errorCode,
    errorMessage: record.errorMessage,
    meta: meta ?? null,
    rawMeta: record.rawMeta,
    contentExists: false,
  }
  asset.contentExists = isLinkedMeta(meta) || (await assetPersistenceService.contentExists(asset))
  if (!asset.contentExists) {
    assetRuntimeStore.setStatus(asset.id, 'missing', '正文文件缺失')
  }
  context.assertActive()
  return asset
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function getContentMeta(value: unknown): AssetContentMeta {
  if (!isRecord(value)) return { storageKind: 'binary', extension: '', byteLength: 0 }
  return {
    storageKind: value.storageKind === 'text' ? 'text' : 'binary',
    extension: getString(value.extension) ?? '',
    ...(typeof value.mimeType === 'string' ? { mimeType: value.mimeType } : {}),
    byteLength: typeof value.byteLength === 'number' && Number.isSafeInteger(value.byteLength)
      ? Math.max(0, value.byteLength)
      : 0,
    ...(typeof value.contentSha256 === 'string' ? { contentSha256: value.contentSha256 } : {}),
  }
}

function isLinkedMeta(meta: AssetMetaFile | undefined): boolean {
  return isRecord(meta?.metadata?.source) && meta.metadata.source.type === 'linked-file'
}

export const globalMediaItemLoader = new MediaItemLoader()

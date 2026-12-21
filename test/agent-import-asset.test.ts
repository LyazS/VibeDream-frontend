import { appendLast } from './helpers/agent-history'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import { IDBFactory } from 'fake-indexeddb'
import { indexedDBService } from '@/core/storage/IndexedDBService'
import { AgentSessionStore } from '@/core/agent/runtime/AgentSessionStore'
import { executeImportAsset } from '@/core/agent/tools/importAsset'
import { createAssetModule } from '@/core/modules/AssetModule'
import { createUnifiedMediaModule } from '@/core/modules/UnifiedMediaModule'
import { createUnifiedDirectoryModule } from '@/core/modules/UnifiedDirectoryModule'
import { ModuleRegistry, MODULE_NAMES } from '@/core/modules/ModuleRegistry'
import { JobRuntime } from '@/core/jobs/JobRuntime'
import {
  createMediaReadyRequest,
  createMediaReadyResolver,
} from '@/core/jobs/resolvers/MediaReadyResolver'
import { createMediaFileAvailableResolver } from '@/core/jobs/resolvers/MediaFileAvailableResolver'
import { createMediaDecodedResolver } from '@/core/jobs/resolvers/MediaDecodedResolver'
import { createMediaSourceProcessedResolver } from '@/core/jobs/resolvers/MediaSourceProcessedResolver'
import { assetPersistenceService } from '@/core/asset/persistence'
import { MediaItemLoader } from '@/core/managers/media/MediaItemLoader'
import { fileSystemService } from '@/core/managers/filesystem/fileSystemService'
import { BunnyProcessor, type BunnyProcessingResult } from '@/core/bunnyUtils/BunnyProcessor'
import { deleteAgentImageSource } from '@/core/agent/services/agentImageService'
import type { ToolExecutionContext, ToolResult } from '@/core/agent/tools/types'
import type { AgentSession } from '@/core/agent/types'
import { AgentMessageRole, emptyAgentDraft, MessagePartType } from '@/core/agent/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { SimpleCommand } from '@/core/modules/commands/types'
import { agentFiles, agentImageFixture, originalPng } from './helpers/agent-files'

const active = vi.hoisted(() => ({ store: null as unknown as ReturnType<typeof makeStore> }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => active.store }))
vi.mock('@/core/managers/filesystem/fileSystemService', async () => {
  const { agentFiles: files, agentFileSystem: fs } = await import('./helpers/agent-files')
  return {
    fileSystemService: {
      paths: fs.paths,
      checkPermission: vi.fn(async () => ({ hasAccess: true })),
      directoryExists: vi.fn(async () => true),
      createDirectory: vi.fn(async () => {}),
      writeFile: vi.fn(async (path: string, data: Blob | string) => {
        files.set(path, typeof data === 'string' ? new Blob([data]) : data)
      }),
      readFile: vi.fn(async (path: string) => {
        const file = files.get(path)
        if (!file) throw new DOMException('Missing file', 'NotFoundError')
        return file.text()
      }),
      readFileAsBlob: vi.fn(async (path: string) => {
        const file = files.get(path)
        if (!file) throw new DOMException('Missing file', 'NotFoundError')
        return file
      }),
      readAgentAttachment: fs.readAgentAttachment.bind(fs),
      deleteAgentAttachment: fs.deleteAgentAttachment.bind(fs),
      fileExists: vi.fn(async (path: string) => files.has(path)),
      deleteFile: vi.fn(async (path: string) => {
        files.delete(path)
      }),
      listDirectory: vi.fn(async (path: string) =>
        [...files.keys()]
          .filter((name) => fs.paths.dirname(name) === path)
          .map((name) => ({ path: name, name: fs.paths.basename(name), kind: 'file' })),
      ),
    },
  }
})

function makeStore() {
  const registry = new ModuleRegistry()
  const assetModule = createAssetModule(registry)
  registry.register(MODULE_NAMES.ASSET, assetModule)
  const media = createUnifiedMediaModule(registry)
  registry.register(MODULE_NAMES.MEDIA_ASSET, media)
  const directory = createUnifiedDirectoryModule(registry)
  const root = directory.initializeRootDirectory()
  const timelineItems = reactive<UnifiedTimelineItemData[]>([])
  const removeTimelineItem = async (id: string) => {
    const index = timelineItems.findIndex((item) => item.id === id)
    if (index >= 0) timelineItems.splice(index, 1)
  }
  registry.register('timeline', { timelineItems: ref(timelineItems), removeTimelineItem })
  const runtime = new JobRuntime({ schedulerOptions: { concurrency: { 'local-heavy': 2 } } })
  runtime.registerResolver(createMediaFileAvailableResolver(media))
  runtime.registerResolver(createMediaDecodedResolver(media))
  runtime.registerResolver(createMediaSourceProcessedResolver(media))
  runtime.registerResolver(createMediaReadyResolver(media))
  const commands: SimpleCommand[] = []
  return {
    ...media,
    ...assetModule,
    ...directory,
    directories: directory.directories.value,
    projectId: 'p1',
    rootId: root.id,
    timelineItems,
    commands,
    runtime,
    ensureMediaReady: vi.fn((id: string) => runtime.ensure(createMediaReadyRequest(id))),
    getTrack: (id: string) => (id === 'video' ? { id, type: 'video' } : undefined),
    addTimelineItem: async (item: UnifiedTimelineItemData) => {
      timelineItems.push(item)
    },
    removeTimelineItem,
    getTimelineItem: (id: string) => timelineItems.find((item) => item.id === id),
    ensureTimelineItemResolved: vi.fn(async () => {}),
    startBatch: () => {
      const batch: SimpleCommand[] = []
      return { addCommand: (command: SimpleCommand) => batch.push(command), build: () => batch }
    },
    executeBatchCommand: vi.fn(async (batch: SimpleCommand[]) => {
      for (const command of batch) {
        await command.execute()
        commands.push(command)
      }
    }),
  }
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function decoded(): BunnyProcessingResult {
  return {
    bunnyObjects: { originalWidth: 3840, originalHeight: 2160 },
    duration: 150,
    durationN: 150n,
  }
}
function context(overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  return {
    toolCallId: crypto.randomUUID(),
    userId: 'u1',
    projectId: 'p1',
    sessionId: 's1',
    modelCallId: 'm1',
    signal: new AbortController().signal,
    isCurrent: () => true,
    ...overrides,
  }
}
function session(): AgentSession {
  return {
    id: 's1',
    userId: 'u1',
    projectId: 'p1',
    createdAt: '',
    updatedAt: '',
    latestModelCall: null,
    draft: emptyAgentDraft(),
    usageRecords: {},
    messages: [
      {
        id: 'message',
        role: AgentMessageRole.USER,
        created_at: '',
        parts: [{ type: MessagePartType.IMAGE, attachmentId: 'image' }],
      },
    ],
  }
}
function payload(result: ToolResult) {
  return JSON.parse(result.output)
}
async function persistFile(path: string, data: Parameters<typeof fileSystemService.writeFile>[1]) {
  agentFiles.set(path, typeof data === 'string' ? new Blob([data]) : (data as Blob))
}
function mediaByName(name: string) {
  return active.store.getAllMediaItems().find((item) => item.name === name)!
}
let sessions: AgentSessionStore

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 3840, height: 2160, close: vi.fn() }))
  indexedDBService.close()
  vi.stubGlobal('indexedDB', new IDBFactory())
  agentFiles.clear()
  vi.mocked(fileSystemService.writeFile).mockImplementation(persistFile)
  await assetPersistenceService.initialize('p1')
  active.store = makeStore()
  sessions = new AgentSessionStore()
  await appendLast(sessions, session(), [agentImageFixture('image')])
  vi.spyOn(BunnyProcessor.prototype, 'processMedia').mockImplementation(async () => decoded())
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  indexedDBService.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('import_asset integration', () => {
  it('imports the original bytes and returns a usable library path', async () => {
    const result = await executeImportAsset({ attachmentId: 'image' }, context())
    expect(result.success).toBe(true)
    expect(payload(result)).toMatchObject({
      mediaType: 'image',
      width: 3840,
      height: 2160,
      path: '/source.png',
    })
    const media = mediaByName('source.png')
    expect(media.mediaStatus).toBe('ready')
    expect(media.parentDirectoryId).toBe(active.store.rootId)
    expect(
      Buffer.from(await agentFiles.get(`projects/p1/assets/${media.id}.png`)!.arrayBuffer()),
    ).toEqual(originalPng)
    const meta = JSON.parse(await agentFiles.get(`projects/p1/assets/${media.id}.meta`)!.text())
    expect(meta).toMatchObject({
      kind: 'asset',
      id: media.id,
      family: 'media',
      format: 'media.png',
      content: { storageKind: 'binary', extension: '.png' },
      metadata: { mediaType: 'image', source: { type: 'user-selected' } },
    })
    expect(meta.metadata.source).not.toHaveProperty('importContext')
  })

  it('uses the target directory and allocates independent names for repeated and concurrent imports', async () => {
    const target = active.store.createDirectory('images', active.store.rootId)
    if (!target.success) throw new Error(target.error)
    const args = { attachmentId: 'image', targetDirPath: '/images' }
    const first = await executeImportAsset(args, context())
    const concurrent = await Promise.all([
      executeImportAsset(args, context()),
      executeImportAsset(args, context()),
    ])
    const paths = [first, ...concurrent].map((result) => {
      expect(result.success).toBe(true)
      return payload(result).path as string
    })
    expect(new Set(paths).size).toBe(3)
    expect(paths.map((path) => path.split('/').pop()).sort()).toEqual([
      'source (2).png',
      'source (3).png',
      'source.png',
    ])
    expect(active.store.getAssetIdsInDirectory(target.directory.id)).toHaveLength(3)
  })

  it.each([
    [{ userId: 'other' }, 'attachment_not_found'],
    [{ sessionId: 'other' }, 'attachment_not_found'],
    [{ projectId: 'other' }, 'workspace_changed'],
  ])('rejects attachments from another scope %j', async (scope, code) => {
    const result = await executeImportAsset({ attachmentId: 'image' }, context(scope))
    expect(result.success).toBe(false)
    expect(payload(result).code).toBe(code)
    expect(active.store.getAllMediaItems()).toHaveLength(0)
  })

  it('rejects an attachment that the current session does not reference', async () => {
    const changed = session()
    const { sessionKey, messageId } = (await sessions.readImage(changed, 'image'))!
    await indexedDBService.transaction('agentMessages', 'readwrite', (table) =>
      table.delete([sessionKey, messageId]),
    )
    const result = await executeImportAsset({ attachmentId: 'image' }, context())
    expect(result.success).toBe(false)
    expect(payload(result).code).toBe('attachment_not_found')
    expect(active.store.getAllMediaItems()).toHaveLength(0)
  })

  it('rejects assistant images even when stored in the session', async () => {
    const changed = session()
    changed.messages[0]!.role = AgentMessageRole.ASSISTANT
    await expect(appendLast(sessions, changed, [agentImageFixture('image')])).rejects.toThrow(
      'UNREFERENCED_AGENT_ATTACHMENT',
    )
    const { sessionKey } = (await sessions.readImage(changed, 'image'))!
    // 手动构造损坏的记录，模拟数据库中实际指向助手消息的图片。
    await indexedDBService.transaction('agentMessages', 'readwrite', (table) =>
      table.put({ ...changed.messages[0], sessionKey, parentId: null }),
    )
    expect(await sessions.readImage(changed, 'image')).toBeDefined()
    const result = await executeImportAsset({ attachmentId: 'image' }, context())
    expect(payload(result).code).toBe('attachment_not_found')
    expect(active.store.getAllMediaItems()).toHaveLength(0)
  })

  it('requires the local original even when the upload URL is still valid', async () => {
    const image = (await sessions.readImage(session(), 'image'))!
    await sessions.updateImageUpload(
      image,
      'dashscope',
      {
        providerId: 'dashscope',
        reference: 'oss://dashscope-instant/image',
        expiresAt: '2099-01-01T00:00:00Z',
      },
      () => true,
    )
    agentFiles.delete(image.original.relativePath)
    const result = await executeImportAsset({ attachmentId: 'image' }, context())
    expect(payload(result).code).toBe('file_missing')
    expect(active.store.getAllMediaItems()).toHaveLength(0)
  })

  it('rejects malformed arguments, missing targets and file targets before importing', async () => {
    for (const args of [{}, { attachmentId: ' ' }, { attachmentId: 'image', targetDirPath: 1 }]) {
      expect(payload(await executeImportAsset(args, context())).code).toBe('invalid_arguments')
    }
    expect(
      payload(
        await executeImportAsset({ attachmentId: 'image', targetDirPath: '/missing' }, context()),
      ).code,
    ).toBe('path_not_found')
    await executeImportAsset({ attachmentId: 'image' }, context())
    expect(
      payload(
        await executeImportAsset(
          { attachmentId: 'image', targetDirPath: '/source.png' },
          context(),
        ),
      ).code,
    ).toBe('directory_not_found')
    expect(active.store.getAllMediaItems()).toHaveLength(1)
  })

  it('does not report success after a meta write failure and retries successfully', async () => {
    vi.mocked(fileSystemService.writeFile).mockImplementation(async (path, data) => {
      if (path.endsWith('.meta')) throw new Error('write failed')
      return persistFile(path, data)
    })
    const failed = await executeImportAsset({ attachmentId: 'image' }, context())
    expect(failed.success).toBe(false)
    expect(payload(failed)).not.toHaveProperty('path')
    vi.mocked(fileSystemService.writeFile).mockImplementation(persistFile)
    const retry = await executeImportAsset({ attachmentId: 'image' }, context())
    expect(retry.success).toBe(true)
    expect(payload(retry).path).toMatch(/^\/source( \(\d+\))?\.png$/)
  })

  it('cancels during the original write without returning a path', async () => {
    const writing = deferred()
    vi.mocked(fileSystemService.writeFile).mockImplementationOnce(async (path, data) => {
      await writing.promise
      return persistFile(path, data)
    })
    const controller = new AbortController()
    const pending = executeImportAsset(
      { attachmentId: 'image' },
      context({ signal: controller.signal }),
    )
    await vi.waitFor(() => expect(fileSystemService.writeFile).toHaveBeenCalledTimes(1))
    controller.abort()
    writing.resolve()
    const result = await pending
    expect(result.success).toBe(false)
    expect(payload(result).code).toBe('cancelled')
  })

  it('stops writing when the project changes during the original write', async () => {
    const blocked = deferred()
    vi.mocked(fileSystemService.writeFile).mockImplementationOnce(async (path, data) => {
      await blocked.promise
      return persistFile(path, data)
    })
    const pending = executeImportAsset({ attachmentId: 'image' }, context())
    await vi.waitFor(() => expect(fileSystemService.writeFile).toHaveBeenCalledOnce())
    active.store.projectId = 'p2'
    await assetPersistenceService.initialize('p2')
    blocked.resolve()
    const result = await pending
    expect(result.success).toBe(false)
    expect(payload(result)).not.toHaveProperty('path')
    expect([...agentFiles.keys()].some((path) => path.startsWith('projects/p2/'))).toBe(false)
  })

  it('keeps the asset after deleting the session and reloads it from meta', async () => {
    const result = await executeImportAsset({ attachmentId: 'image' }, context())
    expect(result.success).toBe(true)
    const media = mediaByName('source.png')
    for (const image of await sessions.delete(session())) await deleteAgentImageSource(image)
    expect(active.store.getMediaItem(media.id)!.mediaStatus).toBe('ready')
    const [reloaded] = await new MediaItemLoader().loadAssetsFromMeta('p1')
    expect(reloaded).toMatchObject({
      id: media.id,
      mediaType: 'image',
      parentDirectoryId: active.store.rootId,
    })
    expect(
      Buffer.from(await (await assetPersistenceService.loadMediaFile(reloaded!)).arrayBuffer()),
    ).toEqual(originalPng)
  })
})

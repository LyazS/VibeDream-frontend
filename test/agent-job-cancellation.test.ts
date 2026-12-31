import { afterEach, expect, it, vi } from 'vitest'
import { JobRuntime } from '@/core/jobs/JobRuntime'
import type { ResolveContext } from '@/core/jobs/ResourceResolver'
import {
  createMediaReadyRequest,
  createMediaReadyResolver,
} from '@/core/jobs/resolvers/MediaReadyResolver'
import { createMediaSourceProcessedResolver } from '@/core/jobs/resolvers/MediaSourceProcessedResolver'
import { createMediaDecodedResolver } from '@/core/jobs/resolvers/MediaDecodedResolver'
import { createMediaFileAvailableResolver } from '@/core/jobs/resolvers/MediaFileAvailableResolver'
import { createUnifiedMediaModule } from '@/core/modules/UnifiedMediaModule'
import { ModuleRegistry, MODULE_NAMES } from '@/core/modules/ModuleRegistry'
import { assetPersistenceService } from '@/core/asset/persistence'
import { getDataSourceRegistry } from '@/core/datasource/registry'
import { createLinkedFileSource } from '@/core/datasource/providers/linked-file/LinkedFileSource'
import { generateVideoThumbnail } from '@/core/bunnyUtils/thumbGenerator'
import { BunnyClip } from '@/core/mediabunny/bunny-clip'
import { BunnyProcessor } from '@/core/bunnyUtils/BunnyProcessor'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'

vi.mock('@/core/managers/filesystem/fileSystemService', () => ({ fileSystemService: {} }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: vi.fn() }))
vi.mock('@/core', () => ({
  createUnifiedMediaItemData: vi.fn(),
  MediaItemQueries: {},
  UnifiedMediaItemActions: {},
}))
vi.mock('@/core/asset/persistence', () => ({
  assetPersistenceService: {
    loadMediaFile: vi.fn(),
    assertAssetActive: vi.fn(),
    contextForAsset: () => ({ assertActive: vi.fn() }),
  },
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const root = createMediaReadyRequest('file')
const id = 'media-ready:file'
const cancelled = { name: 'AbortError' }
const child = createMediaReadyRequest('child')

function link(handleId: string) {
  return createLinkedFileSource({
    type: 'linked-file',
    handleKind: 'file',
    size: 3,
    handleId,
    contentSha256: 'a'.repeat(64),
  })
}

function mediaJobs(type = 'user-selected') {
  const item = {
    id: 'file',
    family: 'media',
    name: 'a.png',
    format: 'media.png',
    mediaType: 'image',
    mediaStatus: 'pending',
    runtime: {},
    source: { type, sourceOrigin: 'project-load' },
  } as UnifiedMediaItemData
  const registry = new ModuleRegistry()
  const getAsset = vi.fn((): UnifiedMediaItemData | undefined => item)
  registry.register(MODULE_NAMES.ASSET, {
    getAsset,
    registerFamilyHandler: vi.fn(),
  } as never)
  const media = createUnifiedMediaModule(registry)
  const jobs = new JobRuntime()
  jobs.registerResolver(createMediaReadyResolver(media))
  jobs.registerResolver(createMediaSourceProcessedResolver(media))
  jobs.registerResolver(createMediaDecodedResolver(media))
  jobs.registerResolver(createMediaFileAvailableResolver(media))
  return { jobs, item, media, getAsset }
}

it.each(['user-selected', 'linked-file'])(
  'cancels an unshared %s decode after its PTC subscriber has left and closes late images',
  async (type) => {
    const { jobs, item } = mediaJobs(type)
    const ctrl = new AbortController()
    const file = new File(['img'], 'img.png')
    const bitmap = { width: 5, height: 5, close: vi.fn() }
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<typeof bitmap>()
    vi.mocked(assetPersistenceService.loadMediaFile).mockResolvedValueOnce(file)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => {
        entered.resolve()
        return gate.promise
      }),
    )
    const decode = vi.spyOn(BunnyProcessor.prototype, 'processMedia')
    const pending = jobs.ensure(root, ctrl.signal)
    await entered.promise
    ctrl.abort()
    await expect(pending).rejects.toMatchObject(cancelled)
    const signal = decode.mock.calls[0]![2]!.signal!
    expect(signal.aborted).toBe(false)
    expect(await jobs.cancel(id)).toBe(true)
    expect(signal.aborted).toBe(true)
    expect(item.mediaStatus).toBe('cancelled')
    expect(jobs.getNodes()).toEqual([])
    gate.resolve(bitmap)
    await vi.waitFor(() => expect(bitmap.close).toHaveBeenCalledOnce())
    expect(item.runtime.bunny).toBeUndefined()
    expect(item.mediaStatus).toBe('cancelled')
  },
)

it.each(['user-selected', 'linked-file'])(
  'cancels %s file preparation through the full dependency chain',
  async (type) => {
    const { jobs, item, media } = mediaJobs(type)
    const entered = Promise.withResolvers<AbortSignal>()
    const gate = Promise.withResolvers<File>()
    vi.mocked(assetPersistenceService.loadMediaFile).mockImplementationOnce((_item, opts) => {
      entered.resolve(opts!.signal!)
      return gate.promise
    })
    const pending = jobs.ensure(root)
    const signal = await entered.promise
    const cancelling = jobs.cancel(id)
    await expect(pending).rejects.toMatchObject(cancelled)
    expect(await cancelling).toBe(true)
    expect(signal.aborted).toBe(true)
    gate.resolve(new File(['file'], 'a.png'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(media.hasPreparedMediaFile(item.id)).toBe(false)
    expect(item.mediaStatus).toBe('cancelled')
    expect(item.source.progress).not.toBe(100)
    expect(jobs.getNodes()).toEqual([])
  },
)

it.each(['user-selected', 'linked-file'])(
  'keeps the same %s asset usable across prepare and decode when its binding is refreshed',
  async (type) => {
    const { jobs, item } = mediaJobs(type)
    const refresh = (id: string) => {
      item.source = type === 'linked-file' ? link(id) : { ...item.source }
    }
    refresh('first')
    vi.mocked(assetPersistenceService.loadMediaFile).mockImplementationOnce(async () => {
      refresh('relinked')
      return new File(['img'], 'a.png')
    })
    const bunnyObjects = { originalWidth: 7 }
    vi.spyOn(BunnyProcessor.prototype, 'processMedia').mockImplementationOnce(async () => {
      expect(item.source.progress).toBe(100)
      refresh('reopened')
      return { bunnyObjects, durationN: 15n, duration: 15 }
    })
    await expect(jobs.ensure(root)).resolves.toMatchObject({ status: 'ready' })
    expect(item.runtime.bunny).toBe(bunnyObjects)
    expect(item.duration).toBe(15)
  },
)

it.each(['relink', 'reauthorize', 'unchanged'])(
  'limits a late permission error to its still-active handle during %s',
  async (action) => {
    const { media, item } = mediaJobs('linked-file')
    item.source = link('first')
    const read = Promise.withResolvers<File>()
    vi.mocked(assetPersistenceService.loadMediaFile).mockReturnValueOnce(read.promise)
    const pending = media.prepareMediaFileDirectly(item)
    const recovered = new File(['img'], 'a.png')
    if (action === 'relink') item.source = link('second')
    if (action === 'reauthorize') item.source.checkedFile = recovered
    const error = new DOMException('denied', 'NotAllowedError')
    read.reject(error)
    await expect(pending).rejects.toBe(error)
    expect(item.source.issue).toBe(action === 'unchanged' ? 'permission' : undefined)
    expect(item.source.checkedFile).toBe(action === 'reauthorize' ? recovered : undefined)
    expect(item.mediaStatus).toBe(action === 'unchanged' ? 'missing' : 'asyncprocessing')
  },
)

it.each(['user-selected', 'linked-file'])(
  'disposes late %s SVG decoding without replacing a committed edit',
  async (type) => {
    const { item, media } = mediaJobs(type)
    item.format = 'media.svg'
    item.content = { extension: '.svg', storageKind: 'binary', byteLength: 3 }
    const current = { originalWidth: 9 }
    const close = vi.fn()
    vi.mocked(assetPersistenceService.loadMediaFile).mockResolvedValueOnce(
      new File(['svg'], 'a.svg'),
    )
    vi.spyOn(BunnyProcessor.prototype, 'processMedia').mockImplementationOnce(async (draft) => {
      const bunnyObjects = { imageClip: { close } as unknown as ImageBitmap }
      draft.runtime.bunny = bunnyObjects
      item.content = { ...item.content }
      item.runtime.bunny = current
      return { bunnyObjects, durationN: 15n, duration: 15 }
    })
    await expect(media.decodePreparedMediaFileDirectly(item)).rejects.toThrow('解码结果已失效')
    expect(item.runtime.bunny).toBe(current)
    expect(close).toHaveBeenCalledOnce()
    expect(item.source.errorMessage).toBeUndefined()
  },
)

it('does not cache a prepared file after asset removal', async () => {
  const { item, media, getAsset } = mediaJobs()
  vi.mocked(assetPersistenceService.loadMediaFile).mockImplementationOnce(async () => {
    getAsset.mockReturnValue(undefined)
    return new File(['img'], 'a.png')
  })
  await expect(media.prepareMediaFileDirectly(item)).rejects.toThrow('媒体项目已移除')
  expect(media.hasPreparedMediaFile(item.id)).toBe(false)
})

it('passes the owner signal to the existing media readiness watcher', async () => {
  const { jobs, item, media } = mediaJobs()
  item.mediaStatus = 'asyncprocessing'
  vi.spyOn(media, 'prepareMediaFileDirectly').mockResolvedValue(undefined)
  const entered = Promise.withResolvers<AbortSignal>()
  vi.spyOn(media, 'waitForMediaItemReady').mockImplementation(async (_id, signal) => {
    entered.resolve(signal!)
    return new Promise((_resolve, reject) =>
      signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }),
    )
  })
  const pending = jobs.ensure(root)
  const signal = await entered.promise
  const stopping = jobs.cancel(id)
  await expect(pending).rejects.toMatchObject(cancelled)
  await stopping
  expect(signal.aborted).toBe(true)
})

it('does not remove a new prepared file when an old decoder unwinds', async () => {
  const { item, media } = mediaJobs()
  const processor = getDataSourceRegistry().getProcessor(item.source.type)!
  const gate = Promise.withResolvers<void>()
  vi.spyOn(processor, 'prepareMediaFileForDag').mockResolvedValue({
    file: new File([], 'a.png'),
    mediaType: null,
  })
  vi.spyOn(processor, 'decodePreparedMediaFileForDag').mockReturnValueOnce(gate.promise)
  await media.prepareMediaFileDirectly(item)
  const pending = media.decodePreparedMediaFileDirectly(item)
  await media.prepareMediaFileDirectly(item)
  gate.resolve()
  await pending
  expect(media.hasPreparedMediaFile(item.id)).toBe(true)
})

it('does not start a late file or decode job when the root is cancelled during isSatisfied', async () => {
  const { jobs, media } = mediaJobs()
  const prepare = vi.spyOn(media, 'prepareMediaFileDirectly')
  const created: string[] = []
  jobs.onResourceEvent((e) => {
    if (e.type === 'resource:created') created.push(e.node.id)
  })
  const pending = jobs.ensure(root)
  const stop = jobs.cancel(id)
  await expect(pending).rejects.toMatchObject(cancelled)
  expect(await stop).toBe(true)
  expect(created).toEqual([id])
  expect(prepare).not.toHaveBeenCalled()
})

it.each(['parent', 'subscriber'])('preserves dependencies shared with another %s', async (via) => {
  const jobs = new JobRuntime()
  const entered = Promise.withResolvers<AbortSignal>()
  const gate = Promise.withResolvers<string>()
  jobs.registerResolver({
    type: root.type,
    getKey: () => root.key,
    getDependencies: async ({ node }) => (node.key === 'child' ? [] : [child]),
    resolve: async ({ node, signal }) => {
      if (node.key === 'child') {
        entered.resolve(signal)
        return gate.promise
      }
      return 'done'
    },
  })
  const pending = jobs.ensure(root)
  const other = jobs.ensure(via === 'parent' ? createMediaReadyRequest('other') : child)
  const shared = await entered.promise
  const stopping = jobs.cancel(id)
  await expect(pending).rejects.toMatchObject(cancelled)
  expect(await stopping).toBe(true)
  expect(shared.aborted).toBe(false)
  gate.resolve('done')
  await expect(other).resolves.toBe('done')
  expect(jobs.getNodes()).toEqual([])
})

it.each(['dependencies', 'success', 'failure'])(
  'isolates a same-ID replacement from late %s and callbacks',
  async (stage) => {
    const jobs = new JobRuntime({ schedulerOptions: { concurrency: { 'local-heavy': 2 } } })
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<ResolveContext>()
    const restart = Promise.withResolvers<string>()
    const replacement = Promise.withResolvers<void>()
    const events: string[] = []
    const emit = vi.fn()
    let first = true
    jobs.onDomainEvent(emit)
    jobs.onResourceEvent(({ type, node }) => events.push(type + node.id))
    jobs.registerResolver({
      type: root.type,
      getKey: () => root.key,
      getDependencies: async (ctx) => {
        if (first && stage === 'dependencies') {
          entered.resolve(ctx)
          await gate.promise
          return [child]
        }
        return []
      },
      resolve: async (ctx) => {
        if (!first) {
          replacement.resolve()
          return restart.promise
        }
        entered.resolve(ctx)
        await gate.promise
        if (stage === 'failure') throw new Error('late failure')
        return 'old'
      },
    })
    const pending = jobs.ensure(root)
    const previous = await entered.promise
    const stop = jobs.cancel(id)
    await expect(pending).rejects.toMatchObject(cancelled)
    expect(await stop).toBe(true)
    first = false
    const next = jobs.ensure(root)
    await replacement.promise
    events.length = 0
    previous.update({ progress: 1 })
    previous.emit({ type: 'late', resourceId: id })
    await expect(previous.ensure(child)).rejects.toMatchObject(cancelled)
    gate.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(emit).not.toHaveBeenCalled()
    expect(events).toEqual([])
    expect(jobs.getNode(id)).toMatchObject({ status: 'running', deps: [] })
    restart.resolve('new')
    await expect(next).resolves.toBe('new')
    expect(jobs.getNodes()).toEqual([])
  },
)

it('observes the last shared subscriber leaving in the same turn as the parent cancellation', async () => {
  const jobs = new JobRuntime()
  const entered = Promise.withResolvers<AbortSignal>()
  const gate = Promise.withResolvers<void>()
  const ctrl = new AbortController()
  jobs.registerResolver({
    type: root.type,
    getKey: () => root.key,
    getDependencies: async ({ node }) => (node.key === child.key ? [] : [child]),
    resolve: async ({ signal }) => {
      entered.resolve(signal)
      return gate.promise
    },
  })
  const pending = jobs.ensure(root)
  const shared = jobs.ensure(child, ctrl.signal)
  const signal = await entered.promise
  ctrl.abort()
  const stop = jobs.cancel(id)
  await expect(shared).rejects.toMatchObject(cancelled)
  await expect(pending).rejects.toMatchObject(cancelled)
  await stop
  gate.resolve()
  expect(signal.aborted).toBe(true)
})

it('releases the thumbnail clip immediately and closes a late sample only once', async () => {
  const ctrl = new AbortController()
  const sample = { close: vi.fn(), toVideoFrame: vi.fn() }
  const gate = Promise.withResolvers<typeof sample>()
  const entered = Promise.withResolvers<void>()
  const media = {
    ready: Promise.resolve(),
    duration: 1,
    durationN: 30n,
    videoSamplesAtTimestamps: () => null,
    audioBuffersFunc: () => null,
    videoGetSample: () => () => {
      entered.resolve()
      return gate.promise
    },
  }
  const dispose = vi.spyOn(BunnyClip.prototype, 'dispose')
  const pending = generateVideoThumbnail(media as never, undefined, 100, 60, undefined, ctrl.signal)
  await entered.promise
  ctrl.abort()
  await expect(pending).rejects.toMatchObject(cancelled)
  expect(dispose).toHaveBeenCalledOnce()
  gate.resolve(sample)
  await vi.waitFor(() => expect(sample.close).toHaveBeenCalledOnce())
  expect(sample.toVideoFrame).not.toHaveBeenCalled()
})

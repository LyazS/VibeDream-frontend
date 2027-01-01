import { createAssetFileInput } from '@/core/asset/registry'
import { splitGrepLines } from '@/core/asset/files/grepPattern'
import { inspectMedia } from '@/core/asset/files/probe'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { executeScript } from '@/core/agent/ptc/runtime/execute'
import { dispatch } from '@/core/agent/ptc/sdk/dispatch'
import type { ToWorker, FromWorker, Request, Authorize } from '@/core/agent/ptc/shared/protocol'
import { ExecutionContext, ExecutionLease } from '@/core/agent/ptc/runtime/execution'
import { ResultCollector } from '@/core/agent/ptc/runtime/result'
import { resolveCapabilities } from '@/core/agent/ptc/runtime/capabilities'
import { scriptFile } from '@/core/agent/ptc/modules/fs'
import { createTextLibraryAssetData } from '@/core/text-assets/types'
import { createAssetModule } from '@/core/modules/AssetModule'
import { createUnifiedMediaModule } from '@/core/modules/UnifiedMediaModule'
import { createUnifiedTextAssetModule } from '@/core/modules/UnifiedTextAssetModule'
import { ModuleRegistry, MODULE_NAMES } from '@/core/modules/ModuleRegistry'
import { assetPersistenceService } from '@/core/asset/persistence'
import * as libraryLock from '@/core/directory/libraryLock'
import { withProjectLibraryLock } from '@/core/directory/libraryLock'
import { ensureMediaReadyForInsert } from '@/core/agent/ptc/modules/insertMedia'
import { readFrame } from '@/core/asset/files/pixels'
import { JobRuntime } from '@/core/jobs/JobRuntime'
import { setupTimelineItemBunny } from '@/core/bunnyUtils/timelineItemSetup'
import type { UnifiedMediaItemData } from '@/core/mediaitem/types'

const { read } = vi.hoisted(() => ({ read: vi.fn<() => Promise<Blob>>() }))
vi.mock('@/core/unifiedStore', () => ({ useUnifiedStore: () => store }))
vi.mock('@/core', () => ({
  createUnifiedMediaItemData: vi.fn(),
  MediaItemQueries: {},
  UnifiedMediaItemActions: {},
}))
vi.mock('@/core/managers/filesystem/fileSystemService', () => ({
  fileSystemService: {
    workspaceKey: 'test',
    readFileAsBlob: read,
    paths: { getAssetContentPath: () => '/source.js' },
  },
}))

function setup() {
  const registry = new ModuleRegistry()
  const assets = createAssetModule(registry)
  const root = { id: 'root', name: 'root', type: 'base', parentId: null, childDirIds: [] }
  const directory = {
    getDirectory: () => root,
    getAssetIdsInDirectory: (id: string) =>
      assets
        .getAllAssets()
        .filter((a) => a.parentDirectoryId === id)
        .map((a) => a.id),
  }
  registry.register(MODULE_NAMES.ASSET, assets)
  registry.register(MODULE_NAMES.DIRECTORY, directory)
  assets.addAsset(createTextLibraryAssetData('source', 'source.js', '.js', 'root'))
  return {
    ...assets,
    ...directory,
    ...createUnifiedTextAssetModule(registry),
    ...createUnifiedMediaModule(registry),
    projectId: 'p',
    directories: new Map([[root.id, root]]),
    captureLibraryContext: () => assetPersistenceService.captureContext(),
    tracks: [] as { id: string; name: string; type: string }[],
    timelineItems: [],
    customEffectItems: [],
  }
}
let store: ReturnType<typeof setup>
let controller: AbortController
let owner: AbortController
let request: Request
const execute = (
  args: Parameters<typeof executeScript>[0],
  tool: Parameters<typeof executeScript>[1],
) => executeScript(args, tool, () => true)
const terminated = vi.fn()
class WorkerStub {
  static current: WorkerStub | undefined
  onmessage?: (event: { data: FromWorker }) => void
  onerror?: () => void
  terminate = terminated
  constructor() {
    WorkerStub.current = this
  }
  postMessage(data: ToWorker) {
    if (data.type === 'run')
      this.onmessage?.({ data: { type: 'call', generation: data.generation, id: 1, request } })
  }
}
function context() {
  return {
    userId: 'u',
    sessionId: 's',
    projectId: 'p',
    toolCallId: 't',
    modelCallId: 'm',
    signal: AbortSignal.any([controller.signal, owner.signal]),
    isCurrent: () => true,
  }
}
function harness(allow: Authorize = () => true) {
  const tool = context()
  const lease = new ExecutionLease(tool)
  const execution = new ExecutionContext(
    lease,
    store as never,
    store.captureLibraryContext(),
    new ResultCollector(),
    allow,
  )
  return {
    snapshots: execution.snapshots,
    signal: execution.signal,
    prepare: () => resolveCapabilities(execution),
    script: (path: string) => scriptFile(execution.call('fs.readText'), path),
    call: (req: Request) => dispatch(execution, req),
    close: () => {
      lease.finish()
      return execution.resources.dispose()
    },
  }
}
beforeEach(async () => {
  vi.resetAllMocks()
  vi.stubGlobal('Worker', WorkerStub)
  WorkerStub.current = undefined
  await assetPersistenceService.initialize('p')
  store = setup()
  controller = new AbortController()
  owner = new AbortController()
  request = { name: 'fs.readText', args: ['/source.js'], refs: [] }
})
afterEach(() => {
  controller.abort()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('a renamed script fails just that read and the same chat can run a new script', async () => {
  read.mockImplementationOnce(async () => {
    store.getAsset('source')!.name = 'moved.js'
    return new Blob(['1'])
  })
  const send = vi.spyOn(WorkerStub.prototype, 'postMessage').mockImplementation(function (
    this: WorkerStub,
    data,
  ) {
    if (data.type === 'run')
      this.onmessage?.({
        data: { type: 'done', generation: data.generation, result: {} },
      })
  })
  const failed = await execute(
    { mode: 'file', script: '/source.js', description: 'file' },
    context(),
  )
  expect(send).not.toHaveBeenCalled()
  const next = await execute({ script: '1', description: 'fresh' }, context())
  expect(JSON.parse(failed.output).failure.code).toBe('match_failed')
  expect(next.success).toBe(true)
  expect(send).toHaveBeenCalledOnce()
})

it.each([
  { text: '', lines: [], content: '', truncated: false },
  { text: 'a\r\nb\rc\n', lines: ['a', 'b', 'c'], content: 'b\r', truncated: true },
  { text: '\n\nlast', lines: ['', '', 'last'], content: '\n', truncated: true },
])(
  'paginates one snapshot using the same line boundaries as grep for $text',
  async ({ text, lines, content, truncated }) => {
    read.mockResolvedValueOnce(new Blob([text]))
    const service = harness()
    try {
      const page = await service.call({ ...request, args: ['/source.js', { offset: 2, limit: 1 }] })
      expect(page).toMatchObject({ value: { content, totalLines: lines.length, truncated } })
      expect(read).toHaveBeenCalledOnce()
      expect(splitGrepLines(text)).toEqual(lines)
    } finally {
      await service.close()
    }
  },
)

it.each(['file', 'prepare', 'estimate', 'grep', 'array'])(
  'detaches a blocked %s request before the native response',
  async (phase) => {
    const started = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<never>()
    const block = vi.fn(() => {
      started.resolve()
      return gate.promise
    })
    const service = harness()
    let operation: Promise<unknown>
    if (phase === 'prepare') {
      vi.stubGlobal('VideoEncoder', undefined)
      vi.stubGlobal(
        'OffscreenCanvas',
        class {
          getContext() {
            return {}
          }
          convertToBlob = block
        },
      )
      operation = service.prepare()
    } else if (phase === 'estimate') {
      vi.stubGlobal('navigator', { storage: { estimate: block } })
      operation = service.call({ name: 'fs.write', args: ['/source.js', 'new'], refs: [] })
    } else if (phase === 'array') {
      store.addAsset({
        ...store.getAsset('source')!,
        name: 'a.npy',
        family: 'binary',
        format: 'binary.npy',
        metadata: { shape: [1], dtype: 'uint8' },
        content: { storageKind: 'binary', extension: '.npy', byteLength: 1 },
      } as never)
      read.mockResolvedValueOnce(Object.assign(new Blob(['a']), { arrayBuffer: block }))
      operation = service.call({ name: 'fs.readArray', args: ['/a.npy'], refs: [] })
    } else {
      read.mockImplementation(block)
      operation =
        phase === 'file'
          ? service.script('/source.js')
          : service.call({ name: 'fs.grep', args: ['word'], refs: [] })
    }
    try {
      await started.promise
      controller.abort()
      await expect(operation).rejects.toBe(service.signal.reason)
      expect(block).toHaveBeenCalledOnce()
      // 首个文件尚未读出时不创建正则 Worker，避免在读取期间错过模块加载错误。
      if (phase === 'grep') expect(WorkerStub.current).toBeUndefined()
    } finally {
      gate.reject(Error('late native error'))
      await service.close()
    }
  },
)

for (const kind of ['read', 'queued'] as const) {
  it.each(['cancelled', 'timeout', 'worker_lost', 'owner_lost'])(
    'interrupts ' + kind + ' work on %s with real PTC dispatch',
    async (reason) => {
      vi.useFakeTimers()
      const started = Promise.withResolvers<void>()
      const gate = Promise.withResolvers<void>()
      const queue = kind === 'queued'
      const scope = store.captureLibraryContext()
      const holding = queue ? withProjectLibraryLock(scope, () => gate.promise) : undefined
      if (queue) {
        request = { name: 'fs.write', args: ['/source.js', 'after'], refs: [] }
        vi.stubGlobal('navigator', { storage: { estimate: async () => ({}) } })
        const enqueue = libraryLock.withProjectLibraryLock
        vi.spyOn(libraryLock, 'withProjectLibraryLock').mockImplementation((scope, run, signal) => {
          const pending = enqueue(scope, run, signal)
          if (signal) started.resolve()
          return pending
        })
      } else
        read.mockImplementationOnce(async () => {
          started.resolve()
          await gate.promise
          return new Blob(['late'])
        })
      try {
        const result = execute({ script: '1', description: 'test', timeoutMs: 1000 }, context())
        await started.promise
        expect(WorkerStub.current).toBeDefined()
        if (reason === 'cancelled') controller.abort()
        if (reason === 'timeout') vi.advanceTimersByTime(1000)
        if (reason === 'worker_lost') WorkerStub.current!.onerror!()
        if (reason === 'owner_lost') owner.abort()
        const output = JSON.parse((await result).output)
        expect(output.failure.code).toBe(reason === 'owner_lost' ? 'cancelled' : reason)
        expect(output).not.toHaveProperty('runtime')
        expect(terminated).toHaveBeenCalledOnce()
        expect(output.subcalls).toEqual({ succeeded: 0, failed: 1 })
        gate.resolve()
        await withProjectLibraryLock(scope, async () => {})
        if (queue) expect(read).not.toHaveBeenCalled()
      } finally {
        gate.resolve()
        await holding
      }
    },
  )
}

it('refuses timeline changes when the captured workspace is replaced for the same project', async () => {
  const addTrackWithHistory = vi.fn()
  Object.assign(store, { addTrackWithHistory })
  const service = harness()
  try {
    await assetPersistenceService.initialize('p')
    await expect(
      service.call({ name: 'timeline.addTrack', args: ['video'], refs: [] }),
    ).rejects.toMatchObject({ code: 'workspace_changed' })
    expect(addTrackWithHistory).not.toHaveBeenCalled()
  } finally {
    await service.close()
  }
})

it('reads track membership without building clip details and still checks before deletion', async () => {
  store.tracks.push(
    { id: 't', name: 'A', type: 'video' },
    { id: 'other', name: 'B', type: 'audio' },
  )
  const range = vi.fn(() => ({ timelineStartTime: 0, timelineEndTime: 5 }))
  const items = Array.from({ length: 129 }, (_, i) => ({
    id: 'c' + i,
    trackId: 't',
    mediaType: 'video',
    get timeRange() {
      return range()
    },
  }))
  Object.assign(store, {
    timelineItems: items,
    getTimelineItem: (id: string) => items.find((c) => c.id === id),
  })
  const service = harness()
  const query = (options: unknown) =>
    service.call({ name: 'timeline.tracks', args: [options], refs: [] })
  try {
    const overview = await query({ trackIds: ['t'], start: 10 })
    if ('error' in overview) throw overview.error
    expect(overview.value).toMatchObject([{ id: 't', clipCount: 129 }])
    expect(overview.value).not.toHaveProperty('0.clips')
    expect(overview.links).toHaveLength(1)
    expect(range).not.toHaveBeenCalled()
    expect(await query({ start: 5, stop: 5 })).toMatchObject({ error: { code: 'invalid_range' } })
    expect(await query({ trackIds: ['missing'] })).toMatchObject({
      error: { code: 'track_not_found' },
    })
    expect(await query({ includeClips: true, start: 10, type: 'video' })).toMatchObject({
      value: [{ id: 't', clipCount: 129, clips: [] }],
    })
    expect(range).toHaveBeenCalled()
    const detail = await query({ includeClips: true, type: 'video' })
    if ('error' in detail) throw detail.error
    expect(detail.value).toHaveProperty('0.clips.length', 129)
    expect(detail.links).toHaveLength(130)
    items[0]!.id = 'replacement'
    expect(
      await service.call({
        name: 'timeline.removeTrack',
        args: [{}],
        refs: [overview.links![0]!.ref],
      }),
    ).toMatchObject({ error: { code: 'match_failed' } })
  } finally {
    await service.close()
  }
})

it.each(['fs.glob', 'timeline.tracks'] as const)(
  'rejects cancelled %s scans before returning snapshots',
  async (name) => {
    vi.useFakeTimers()
    for (let i = 0; i < 260; i++) {
      if (name === 'fs.glob')
        store.addAsset(createTextLibraryAssetData('t' + i, i + '.txt', '.txt', 'root'))
      else store.tracks.push({ id: 't' + i, name: 't' + i, type: 'video' })
    }
    const service = harness()
    try {
      const pending = service.call({ name, refs: [], args: name === 'fs.glob' ? ['**'] : [] })
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      controller.abort()
      vi.runAllTimers()
      await expect(pending).rejects.toBe(service.signal.reason)
    } finally {
      await service.close()
    }
  },
)

it.each([true, false])(
  'drops a cancelled shared job subscription (other subscriber: %s)',
  async (shared) => {
    const jobs = new JobRuntime()
    const entered = Promise.withResolvers<AbortSignal>()
    const gate = Promise.withResolvers<string>()
    const released = Promise.withResolvers<void>()
    const request = { type: 'media-ready' as const, key: 'video', input: 'video' }
    const resolve = vi.fn(({ signal }: { signal: AbortSignal }) => {
      entered.resolve(signal)
      return gate.promise
    })
    jobs.registerResolver({ type: request.type, getKey: () => request.key, resolve })
    jobs.onResourceEvent(({ type }) => {
      if (type === 'resource:released') released.resolve()
    })
    const first = jobs.ensure(request, controller.signal)
    const other = shared ? jobs.ensure(request) : undefined
    try {
      const jobSignal = await entered.promise
      controller.abort()
      await expect(first).rejects.toBe(controller.signal.reason)
      expect(jobSignal.aborted).toBe(false)
      expect(jobs.getNodes()[0]?.externalWaiterCount).toBe(shared ? 1 : 0)
    } finally {
      gate.resolve('ready')
    }
    if (other) await expect(other).resolves.toBe('ready')
    await released.promise
    await expect(jobs.ensure(request, controller.signal)).rejects.toBe(controller.signal.reason)
    expect(resolve).toHaveBeenCalledOnce()
    expect(jobs.getNodes()).toHaveLength(0)
  },
)

it('cancels a fragment waiting for the source without creating a late clip runtime', async () => {
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const fragment = { mediaType: 'video', runtime: { clipRuntime: undefined } }
  const media = {
    runtime: {
      bunny: {
        bunnyMedia: {
          get ready() {
            entered.resolve()
            return gate.promise
          },
        },
      },
    },
  }
  const task = setupTimelineItemBunny(fragment as never, media as never, controller.signal)
  try {
    await entered.promise
    controller.abort()
    await expect(task).rejects.toBe(controller.signal.reason)
  } finally {
    gate.resolve()
  }
  await gate.promise
  expect(fragment.runtime.clipRuntime).toBeUndefined()
})

it('removes only the cancelled media readiness subscription', async () => {
  store.addAsset({
    id: 'video',
    family: 'media',
    format: 'media.mp4',
    mediaStatus: 'decoding',
    mediaType: 'video',
    name: 'v.mp4',
  } as never)
  const other = new AbortController()
  const remove = vi.spyOn(controller.signal, 'removeEventListener')
  const first = ensureMediaReadyForInsert(store as never, 'video', controller.signal)
  const second = ensureMediaReadyForInsert(store as never, 'video', other.signal)
  controller.abort()
  await expect(first).rejects.toBe(controller.signal.reason)
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  const asset = store.getMediaItem('video')!
  asset.mediaStatus = 'ready'
  expect(await second).toBe(asset)
})

it('closes a late sample once and skips pre-cancelled decoding', async () => {
  const gate = Promise.withResolvers<{ close: () => void }>()
  const close = vi.fn()
  const load = vi.fn(() => gate.promise)
  const asset = {
    mediaStatus: 'ready',
    duration: 1,
    runtime: {
      bunny: { originalWidth: 2, originalHeight: 2, bunnyMedia: { videoGetSample: () => load } },
    },
  } as unknown as UnifiedMediaItemData
  try {
    const result = readFrame(asset, 0, 1000, undefined, controller.signal)
    controller.abort()
    await expect(result).rejects.toBe(controller.signal.reason)
    await expect(readFrame(asset, 0, 1000, undefined, controller.signal)).rejects.toBe(
      controller.signal.reason,
    )
    expect(load).toHaveBeenCalledOnce()
  } finally {
    gate.resolve({ close })
  }
  await gate.promise
  expect(close).toHaveBeenCalledOnce()
})

it('releases a late bitmap exactly once and starts no decode for a stopped caller', async () => {
  const started = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<ImageBitmap>()
  const closed = Promise.withResolvers<void>()
  const close = vi.fn(() => closed.resolve())
  const decode = vi.fn(() => {
    started.resolve()
    return gate.promise
  })
  vi.stubGlobal('createImageBitmap', decode)
  const file = new File([new Uint8Array([1, 59])], 'late.gif')
  const inspect = () =>
    inspectMedia(
      { ...createAssetFileInput(file, 'media'), signal: controller.signal },
      'gif',
      'image',
    )
  const pending = inspect()
  try {
    await started.promise
    controller.abort()
    await expect(pending).rejects.toBe(controller.signal.reason)
    await expect(inspect()).rejects.toBe(controller.signal.reason)
    expect(decode).toHaveBeenCalledTimes(1)
  } finally {
    gate.resolve({ width: 1, height: 1, close } as unknown as ImageBitmap)
  }
  await closed.promise
  expect(close).toHaveBeenCalledTimes(1)
})

it.each(['cancel', 'replace'] as const)(
  'does not publish a stale clip snapshot after a blocked parameter read (%s)',
  async (reason) => {
    const entered = Promise.withResolvers<void>(),
      gate = Promise.withResolvers<never[]>()
    let item = {
      id: 'effect',
      effectDirectoryId: 'root',
      trackId: 'v',
      runtime: {},
      timeRange: { timelineStartTime: 0, timelineEndTime: 10 },
    }
    Object.assign(store, {
      getTimelineItem: () => undefined,
      getCustomEffectItem: () => item,
      getCustomEffectParamDefinitions: () => {
        entered.resolve()
        return gate.promise
      },
    })
    const service = harness()
    const { snapshots } = service
    try {
      const reading = service.call({ name: 'clip.get', args: ['effect'], refs: [] })
      await entered.promise
      if (reason === 'cancel') {
        controller.abort()
        await expect(reading).rejects.toBe(service.signal.reason)
        gate.resolve([])
      } else {
        item = { ...item }
        gate.resolve([])
        expect(await reading).toMatchObject({ error: { code: 'clip_changed' } })
      }
      await gate.promise
      expect(snapshots.allocate()).toBe(1)
    } finally {
      gate.resolve([])
      await service.close()
    }
  },
)

it.each(['cancelled', 'timeout', 'worker_lost', 'owner_lost'])(
  'releases clip.update before a blocked effect definition read returns on %s',
  async (reason) => {
    vi.useFakeTimers()
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const item = {
      id: 'effect',
      effectDirectoryId: 'root',
      trackId: 'v',
      runtime: {},
      effectParams: { blur: 1 },
      timeRange: { timelineStartTime: 0, timelineEndTime: 10 },
    }
    const definitions = { blur: { type: 'number', default: 1, min: 0, max: 10 } }
    const readParams = vi
      .fn(async (_id: string, _signal: AbortSignal) => {
        entered.resolve()
        await gate.promise
        return definitions
      })
      .mockResolvedValueOnce(definitions)
    const commit = vi.fn()
    Object.assign(store, {
      getTimelineItem: () => undefined,
      getCustomEffectItem: () => item,
      getCustomEffectParamDefinitions: readParams,
      setCustomEffectParams: commit,
    })
    request = { name: 'clip.get', args: [item.id], refs: [] }
    let runs = 0
    const post = WorkerStub.prototype.postMessage
    vi.spyOn(WorkerStub.prototype, 'postMessage').mockImplementation(function (
      this: WorkerStub,
      data,
    ) {
      if (data.type === 'run' && ++runs > 1) {
        this.onmessage?.({
          data: { type: 'done', generation: data.generation, result: {} },
        })
      } else if (data.type === 'reply' && data.id === 1 && !('error' in data.response)) {
        const { value, ref } = data.response
        this.onmessage?.({
          data: {
            type: 'call',
            generation: data.generation,
            id: 2,
            request: { name: 'clip.update', args: [value, { 'effect.blur': 2 }], refs: [ref!] },
          },
        })
      } else post.call(this, data)
    })
    const args = { script: '1', description: 'edit', timeoutMs: 1000 }
    try {
      const task = execute(args, context())
      await entered.promise
      const signal = readParams.mock.calls[0]![1]
      expect(readParams.mock.calls[1]![1]).toBe(signal)
      if (reason === 'cancelled') controller.abort()
      if (reason === 'timeout') vi.advanceTimersByTime(1000)
      if (reason === 'worker_lost') WorkerStub.current!.onerror!()
      if (reason === 'owner_lost') owner.abort()
      expect(signal.aborted).toBe(true)
      expect(JSON.parse((await task).output)).toMatchObject({
        failure: { code: reason === 'owner_lost' ? 'cancelled' : reason },
        subcalls: { succeeded: 1, failed: 1 },
      })
      expect(terminated).toHaveBeenCalledOnce()
      if (reason !== 'owner_lost') {
        controller = new AbortController()
        const next = await execute(args, context())
        expect(next.success).toBe(true)
        expect(JSON.parse(next.output)).not.toHaveProperty('runtime')
      }
    } finally {
      gate.resolve()
      await gate.promise
    }
    expect(commit).not.toHaveBeenCalled()
    expect(readParams).toHaveBeenCalledTimes(2)
  },
)

it.each(['relink', 'deleted', 'rebound', 'replaced'] as const)(
  'keeps a clip snapshot across media recovery but rejects stale edit targets (%s)',
  async (change) => {
    const media = {
      name: 'video.mp4',
      parentDirectoryId: 'root',
      source: { type: 'linked-file', record: { handleId: 'first' } },
      runtime: { bunny: { bunnyMedia: {} } },
      content: {} as { contentSha256?: string },
    }
    let clip = {
      id: 'clip',
      mediaItemId: 'video',
      mediaType: 'video',
      trackId: 'v',
      timelineStatus: 'ready',
      timeRange: { timelineStartTime: 0, timelineEndTime: 10, clipStartTime: 0, clipEndTime: 10 },
    }
    const remove = vi.fn()
    const getMediaItem = vi.fn<() => typeof media | undefined>(() => media)
    Object.assign(store, {
      getTimelineItem: () => clip,
      getMediaItem,
      removeTimelineItemWithHistory: remove,
    })
    const service = harness()
    try {
      const snapshot = await service.call({
        name: 'clip.get',
        args: [clip.id, { groups: [] }],
        refs: [],
      })
      if ('error' in snapshot) throw snapshot.error
      if (change === 'relink') {
        media.source = { type: 'linked-file', record: { handleId: 'new' } }
        media.content.contentSha256 = 'a'.repeat(64)
        media.runtime.bunny = { bunnyMedia: {} }
      }
      if (change === 'deleted') getMediaItem.mockReturnValue(undefined)
      if (change === 'rebound') clip.mediaItemId = 'another'
      if (change === 'replaced') clip = { ...clip }
      const result = await service.call({
        name: 'clip.remove',
        args: [null],
        refs: [snapshot.ref!],
      })
      if (change === 'relink') {
        expect(result).toMatchObject({ value: { removedIds: [clip.id] } })
        expect(remove).toHaveBeenCalledWith(clip.id)
      } else {
        expect(result).toMatchObject({ error: { code: 'clip_changed' } })
        expect(remove).not.toHaveBeenCalled()
      }
    } finally {
      await service.close()
    }
  },
)

it.each(['reauthorize', 'rebuild', 'replace path'] as const)(
  'rechecks the insert destination after building a clip (%s)',
  async (change) => {
    const { insert } = await import('@/core/agent/ptc/modules/timeline')
    const { BatchBuilder } = await import('@/core/modules/UnifiedHistoryModule')
    const { TimelineItemFactory } = await import('@/core/timelineitem/runtime/factory')
    const track = { id: 'track', type: 'video' }
    const asset = {
      id: 'm',
      family: 'media',
      mediaType: 'video',
      format: 'media.mp4',
      name: 'video.mp4',
      parentDirectoryId: 'root',
      mediaStatus: change === 'rebuild' ? 'pending' : 'ready',
      duration: 10,
      content: {},
      source: { type: 'linked-file', record: { handleId: 'first' } },
    }
    store.addAsset(asset as never)
    const commit = vi.fn()
    Object.assign(store, {
      getTrack: () => track,
      getVideoOriginalResolution: () => null,
      ensureMediaReady: async () => store.addAsset({ ...asset, mediaStatus: 'ready' } as never),
      addTimelineItem: commit,
      removeTimelineItem: vi.fn(),
      startBatch: (label: ConstructorParameters<typeof BatchBuilder>[0]) => new BatchBuilder(label),
      executeBatchCommand: (batch: { execute(): Promise<void> }) => batch.execute(),
    })
    vi.spyOn(TimelineItemFactory, 'buildForDag').mockImplementationOnce(
      async ({ originalTimelineItemData }) => {
        if (change === 'reauthorize') asset.source = { ...asset.source }
        else if (change === 'replace path') {
          asset.name = 'moved.mp4'
          store.addAsset({ ...asset, id: 'other', name: 'video.mp4' } as never)
        }
        originalTimelineItemData.timelineStatus = 'ready'
        return { success: true, timelineItem: originalTimelineItemData }
      },
    )
    const pending = insert(
      store as never,
      '/video.mp4',
      { trackId: track.id, start: 0 },
      vi.fn(),
      controller.signal,
    )
    if (change !== 'replace path') {
      await pending
      expect(commit).toHaveBeenCalledWith(expect.objectContaining({ mediaItemId: asset.id }))
    } else {
      await expect(pending).rejects.toMatchObject({ code: 'match_failed' })
      expect(commit).not.toHaveBeenCalled()
    }
  },
)

it('stops a pending insertion without interrupting the shared decoder or adding a clip', async () => {
  const entered = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<void>()
  const insert = vi.fn()
  const t = { id: 'track', type: 'video' }
  store.addAsset({
    id: 'm',
    family: 'media',
    mediaType: 'video',
    format: 'media.mp4',
    name: 'video.mp4',
    parentDirectoryId: 'root',
    mediaStatus: 'pending',
  } as never)
  const media = store.getMediaItem('m')!
  const jobs = new JobRuntime()
  const ready = { type: 'media-ready' as const, key: media.id, input: media.id }
  jobs.registerResolver({
    type: ready.type,
    getKey: () => media.id,
    async resolve({ signal }) {
      entered.resolve()
      await gate.promise
      signal.throwIfAborted()
      media.mediaStatus = 'ready'
    },
  })
  Object.assign(store, {
    getTrack: () => t,
    addTimelineItem: insert,
    ensureMediaReady: (_id: string, signal: AbortSignal) => {
      expect(signal).toBe(service.signal)
      return jobs.ensure(ready, signal)
    },
  })
  const service = harness()
  try {
    const pending = service.call({
      name: 'timeline.insert',
      args: ['/video.mp4', { trackId: t.id, start: 0 }],
      refs: [],
    })
    await entered.promise
    const other = jobs.ensure(ready)
    controller.abort()
    await expect(pending).rejects.toBe(service.signal.reason)
    gate.resolve()
    await other
    expect(media.mediaStatus).toBe('ready')
    expect(insert).not.toHaveBeenCalled()
    expect(store.timelineItems).toEqual([])
  } finally {
    gate.resolve()
    await service.close()
  }
})

it('avoids all probes without binary write grants and keeps text operations when codecs are missing', async () => {
  const canvas = vi.fn(),
    video = vi.fn()
  vi.stubGlobal('OffscreenCanvas', canvas)
  vi.stubGlobal('VideoEncoder', { isConfigSupported: video })
  const readOnly = harness((n) => n === 'fs.readText')
  try {
    expect(await readOnly.prepare()).toMatchObject({
      methods: ['fs.readText'],
      image: [],
      video: [],
    })
    expect(canvas).not.toHaveBeenCalled()
    expect(video).not.toHaveBeenCalled()
  } finally {
    await readOnly.close()
  }
  vi.stubGlobal('OffscreenCanvas', undefined)
  vi.stubGlobal('VideoEncoder', undefined)
  const all = harness()
  try {
    const snapshot = await all.prepare()
    expect(snapshot.methods).toContain('fs.write')
    expect(snapshot.methods).not.toContain('fs.createVideo')
    expect(snapshot.image).toEqual([])
    expect(snapshot.video).toEqual([])
    expect(await all.call({ name: 'fs.createVideo', args: [], refs: [] })).toMatchObject({
      error: { code: 'unavailable' },
    })
  } finally {
    await all.close()
  }
})

it('refreshes storage after acquiring the library lock and rechecks grants before committing', async () => {
  const gate = Promise.withResolvers<void>()
  const queued = Promise.withResolvers<void>()
  const inLock = Promise.withResolvers<void>()
  const estimate = vi.fn(() => {
    inLock.resolve()
    return gate.promise
  })
  vi.stubGlobal('navigator', { storage: { estimate } })
  const hold = Promise.withResolvers<void>()
  const scope = store.captureLibraryContext()
  const busy = withProjectLibraryLock(scope, () => hold.promise)
  const enqueue = libraryLock.withProjectLibraryLock
  vi.spyOn(libraryLock, 'withProjectLibraryLock').mockImplementation((scope, run, signal) => {
    const pending = enqueue(scope, run, signal)
    if (signal) queued.resolve()
    return pending
  })
  let granted = true
  const service = harness(() => granted)
  try {
    const result = service.call({ name: 'fs.write', args: ['/source.js', 'edit'], refs: [] })
    await queued.promise
    expect(estimate).not.toHaveBeenCalled()
    hold.resolve()
    await inLock.promise
    granted = false
    gate.resolve()
    expect(await result).toMatchObject({ error: { code: 'unavailable' } })
    expect(read).not.toHaveBeenCalled()
  } finally {
    hold.resolve()
    gate.resolve()
    await busy
    await service.close()
  }
})

it.each(['timeline.clips', 'timeline.tracks'] as const)(
  'returns observed %s values across yields but rejects writes to replaced or edited targets',
  async (name) => {
    const service = harness()
    const { snapshots } = service
    const items = Array.from({ length: 260 }, (_, index) => ({
      id: 'clip-' + index,
      trackId: 'v',
      mediaType: 'video',
      timeRange: { timelineStartTime: index, timelineEndTime: index + 1 },
    }))
    const track = { id: 'v', name: 'V', type: 'video' }
    store.tracks.push(track, { id: 'a', name: 'A', type: 'audio' })
    const find = vi.fn((id: string) => items.find((item) => item.id === id))
    const remove = vi.fn()
    Object.assign(store, {
      timelineItems: items,
      getTimelineItem: find,
      removeTimelineItemWithHistory: remove,
      removeTrackWithHistory: remove,
    })
    const query = () =>
      service.call({
        name,
        args: name === 'timeline.clips' ? [] : [{ includeClips: true }],
        refs: [],
      })
    try {
      const result = await query()
      if ('error' in result) throw result.error
      expect(snapshots.clips.size).toBe(260)
      expect(find).not.toHaveBeenCalled()
      snapshots.clear()
      const timers = await import('@/core/utils/abortable')
      const yieldSpy = vi.spyOn(timers, 'yieldToMain')
      yieldSpy.mockImplementationOnce(async () => {
        items[0] = { ...items[0]! }
        items[259]!.timeRange.timelineEndTime = 300
        store.tracks[0] = { ...track }
      })
      const observed = await query()
      if ('error' in observed) throw observed.error
      expect(yieldSpy).toHaveBeenCalledTimes(2)
      expect(find).not.toHaveBeenCalled()
      expect(snapshots.clips.size).toBe(260)
      expect(snapshots.tracks.size).toBe(name === 'timeline.clips' ? 0 : 2)
      expect(observed.value).toHaveProperty(
        name === 'timeline.clips' ? '259.stop' : '0.clips.259.stop',
        260,
      )
      for (const i of [0, 259]) {
        const clip = observed.links![name === 'timeline.clips' ? i : i + 1]!
        expect(
          await service.call({ name: 'clip.remove', args: [null], refs: [clip.ref] }),
        ).toMatchObject({ error: { code: 'clip_changed' } })
      }
      if (name === 'timeline.tracks') {
        const refs = [observed.links![0]!.ref]
        const rename = () =>
          service.call({ name: 'timeline.updateTrack', args: [{}, { name: 'V' }], refs })
        expect(await rename()).toMatchObject({ error: { code: 'match_failed' } })
        store.tracks[0] = track
        expect(
          await service.call({ name: 'timeline.removeTrack', args: [{}], refs }),
        ).toMatchObject({
          error: { code: 'match_failed' },
        })
        track.name = 'edited'
        expect(await rename()).toMatchObject({ error: { code: 'match_failed' } })
      }
      expect(remove).not.toHaveBeenCalled()
      snapshots.clear()
      yieldSpy.mockImplementation(async () => controller.abort())
      await expect(query()).rejects.toBe(service.signal.reason)
      expect(snapshots.clips.size).toBe(0)
      expect(snapshots.tracks.size).toBe(0)
    } finally {
      await service.close()
    }
  },
)

it('cancels the first insertion during clip runtime preparation and detaches the signal before redo', async () => {
  const { addTimelineItem } = await import('@/core/agent/ptc/modules/insertMedia')
  const { BatchBuilder } = await import('@/core/modules/UnifiedHistoryModule')
  const { TimelineItemFactory } = await import('@/core/timelineitem/runtime/factory')
  const item = {
    id: 'c',
    trackId: 't',
    mediaType: 'video',
    mediaItemId: 'm',
    runtime: { isInitialized: true },
    timeRange: { timelineStartTime: 0, timelineEndTime: 5, clipStartTime: 0, clipEndTime: 5 },
    timelineStatus: 'ready',
  }
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const bmedia = {
    get ready() {
      started.resolve()
      return gate.promise
    },
  }
  const media = { mediaStatus: 'ready', duration: 10, runtime: { bunny: { bunnyMedia: bmedia } } }
  const commit = vi.fn()
  let batch!: ReturnType<InstanceType<typeof BatchBuilder>['build']>
  Object.assign(store, {
    addTimelineItem: commit,
    removeTimelineItem: vi.fn(),
    getTimelineItem: () => item,
    getMediaItem: () => media,
    startBatch: (label: ConstructorParameters<typeof BatchBuilder>[0]) => new BatchBuilder(label),
    executeBatchCommand: (command: typeof batch) => {
      batch = command
      return batch.execute()
    },
  })
  const first = addTimelineItem(store as never, item as never, vi.fn(), controller.signal)
  try {
    await Promise.race([started.promise, first])
    controller.abort()
    await expect(first).rejects.toBe(controller.signal.reason)
    expect(commit).not.toHaveBeenCalled()
  } finally {
    gate.resolve()
  }
  const next = new AbortController()
  const verify = vi.fn()
  const build = vi
    .spyOn(TimelineItemFactory, 'buildForDag')
    .mockResolvedValue({ success: true, timelineItem: item as never })
  await addTimelineItem(store as never, item as never, verify, next.signal)
  next.abort()
  await batch.undo()
  await batch.execute()
  expect(build.mock.calls.map(([options]) => options.signal)).toEqual([next.signal, undefined])
  expect(verify).toHaveBeenCalledOnce()
  expect(commit).toHaveBeenCalledTimes(2)
})

it('closes a resolved sample without drawing when stopped just before resuming', async () => {
  const draw = vi.fn()
  const close = vi.fn()
  const load = () => Promise.resolve({ draw, close })
  const asset = {
    mediaStatus: 'ready',
    duration: 1,
    runtime: {
      bunny: { originalWidth: 2, originalHeight: 2, bunnyMedia: { videoGetSample: () => load } },
    },
  } as unknown as UnifiedMediaItemData
  const canvas = vi.fn()
  vi.stubGlobal('OffscreenCanvas', canvas)
  const result = readFrame(asset, 0, 1000, undefined, controller.signal)
  queueMicrotask(() => controller.abort())
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(canvas).not.toHaveBeenCalled()
  expect(draw).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
})

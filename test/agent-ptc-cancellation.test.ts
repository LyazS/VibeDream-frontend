import { createAssetFileInput } from '@/core/asset/registry'
import { inspectMedia } from '@/core/asset/files/probe'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PtcTurn } from '@/core/agent/ptc/turn'
import { createDispatcher } from '@/core/agent/ptc/dispatch'
import { createSnapshots } from '@/core/agent/ptc/editing'
import type { ToWorker, FromWorker, Request } from '@/core/agent/ptc/protocol'
import type { RunOutput } from '@/core/agent/ptc/sdk.generated'
import { createTextLibraryAssetData } from '@/core/text-assets/types'
import { createAssetModule } from '@/core/modules/AssetModule'
import { createUnifiedMediaModule } from '@/core/modules/UnifiedMediaModule'
import { createUnifiedTextAssetModule } from '@/core/modules/UnifiedTextAssetModule'
import { ModuleRegistry, MODULE_NAMES } from '@/core/modules/ModuleRegistry'
import { assetPersistenceService } from '@/core/asset/persistence'
import * as libraryLock from '@/core/directory/libraryLock'
import { withProjectLibraryLock } from '@/core/directory/libraryLock'
import { ensureMediaReadyForInsert } from '@/core/agent/ptc/insertMedia'
import { readFrame } from '@/core/asset/files/pixels'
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
  const directory = { getDirectory: () => root }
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
let request: Request
let turn: PtcTurn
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
    signal: controller.signal,
    isCurrent: () => true,
  }
}
function dispatch(snapshots = createSnapshots()) {
  const output: RunOutput = {
    runtime: { state: 'uninitialized', executionCount: 0 },
    shown: [],
    changes: [],
    subcalls: { succeeded: 0, failed: 0 },
  }
  return createDispatcher(context(), output, snapshots, () => true)
}
beforeEach(async () => {
  vi.resetAllMocks()
  vi.stubGlobal('Worker', WorkerStub)
  WorkerStub.current = undefined
  await assetPersistenceService.initialize('p')
  store = setup()
  controller = new AbortController()
  turn = new PtcTurn(() => true)
  request = { name: 'fs.readText', args: ['/source.js'], refs: [] }
})
afterEach(() => {
  controller.abort()
  turn.dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each(['file', 'prepare', 'estimate', 'grep', 'array'])(
  'detaches a blocked %s request before the native response',
  async (phase) => {
    const started = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<never>()
    const block = vi.fn(() => {
      started.resolve()
      return gate.promise
    })
    const service = dispatch()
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
      await expect(operation).rejects.toBe(controller.signal.reason)
      expect(block).toHaveBeenCalledOnce()
      if (phase === 'grep') expect(terminated).toHaveBeenCalledOnce()
    } finally {
      gate.reject(Error('late native error'))
      await service.close()
    }
  },
)

for (const kind of ['read', 'queued'] as const) {
  it.each(['cancelled', 'timeout', 'worker_lost', 'workspace_changed'])(
    'preserves %s across ' + kind + ' with real PTC dispatch',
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
        const result = turn.execute(
          { script: '1', description: 'test', timeoutMs: 1000 },
          context(),
        )
        await started.promise
        expect(WorkerStub.current).toBeDefined()
        if (reason === 'cancelled') controller.abort()
        if (reason === 'timeout') vi.advanceTimersByTime(1000)
        if (reason === 'worker_lost') WorkerStub.current!.onerror!()
        if (reason === 'workspace_changed') {
          await assetPersistenceService.initialize('b')
          await assetPersistenceService.initialize('p')
        }
        const output = JSON.parse((await result).output)
        expect(output.failure.code).toBe(reason)
        expect(terminated).toHaveBeenCalledOnce()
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

it.each(['fs.glob', 'timeline.tracks'] as const)(
  'rejects cancelled %s scans before returning snapshots',
  async (name) => {
    vi.useFakeTimers()
    for (let i = 0; i < 260; i++) {
      if (name === 'fs.glob')
        store.addAsset(createTextLibraryAssetData('t' + i, i + '.txt', '.txt', 'root'))
      else store.tracks.push({ id: 't' + i, name: 't' + i, type: 'video' })
    }
    const service = dispatch()
    try {
      const pending = service.call({ name, refs: [], args: name === 'fs.glob' ? ['**'] : [] })
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      controller.abort()
      vi.runAllTimers()
      await expect(pending).rejects.toBe(controller.signal.reason)
    } finally {
      await service.close()
    }
  },
)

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
    const source = Object.assign(store, {
      getTimelineItem: () => undefined,
      getCustomEffectItem: () => item,
      getCustomEffectParamDefinitions: () => {
        entered.resolve()
        return gate.promise
      },
    })
    const snapshots = createSnapshots()
    const service = dispatch(snapshots)
    try {
      const reading = service.call({ name: 'clip.get', args: ['effect'], refs: [] })
      await entered.promise
      if (reason === 'cancel') {
        controller.abort()
        await expect(reading).rejects.toBe(controller.signal.reason)
        gate.resolve([])
      } else {
        item = { ...item }
        gate.resolve([])
        expect(await reading).toMatchObject({ error: { code: 'clip_changed' } })
      }
      await gate.promise
      const next = await snapshots.get(source as never, 'effect', { groups: [] })
      expect(next.ref).toBe(1)
    } finally {
      gate.resolve([])
      await service.close()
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
  Object.assign(store, {
    getTrack: () => t,
    addTimelineItem: insert,
    ensureMediaReady: async () => {
      entered.resolve()
      await gate.promise
      media.mediaStatus = 'ready'
    },
  })
  const service = dispatch()
  try {
    const pending = service.call({
      name: 'timeline.insert',
      args: ['/video.mp4', { trackId: t.id, start: 0 }],
      refs: [],
    })
    await entered.promise
    controller.abort()
    await expect(pending).rejects.toBe(controller.signal.reason)
    gate.resolve()
    await gate.promise
    expect(media.mediaStatus).toBe('ready')
    expect(insert).not.toHaveBeenCalled()
    expect(store.timelineItems).toEqual([])
  } finally {
    gate.resolve()
    await service.close()
  }
})

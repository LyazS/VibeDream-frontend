import { createAssetFileInput } from '@/core/asset/registry'
import { splitGrepLines } from '@/core/asset/files/grepPattern'
import { inspectMedia } from '@/core/asset/files/probe'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PtcSession } from '@/core/agent/ptc/runtime/session'
import { dispatch } from '@/core/agent/ptc/sdk/dispatch'
import { getClip } from '@/core/agent/ptc/modules/clip'
import type { ToWorker, FromWorker, Request, Authorize } from '@/core/agent/ptc/shared/protocol'
import { SnapshotStore } from '@/core/agent/ptc/modules/snapshots/snapshotStore'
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
let turn: PtcSession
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
function harness(snapshots = new SnapshotStore(), allow: Authorize = () => true) {
  const tool = context()
  const lease = new ExecutionLease(tool)
  const execution = new ExecutionContext(
    lease,
    store as never,
    store.captureLibraryContext(),
    { snapshots, analysis: {} },
    new ResultCollector(),
    allow,
  )
  return {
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
  turn = new PtcSession(() => true)
  request = { name: 'fs.readText', args: ['/source.js'], refs: [] }
})
afterEach(() => {
  controller.abort()
  turn.dispose()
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
        data: { type: 'done', generation: data.generation, result: { closed: false } },
      })
  })
  const failed = await turn.execute(
    { mode: 'file', script: '/source.js', description: 'file' },
    context(),
  )
  expect(send).not.toHaveBeenCalled()
  const next = await turn.execute({ script: '1', description: 'fresh' }, context())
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
      if (phase === 'grep') expect(terminated).toHaveBeenCalledOnce()
    } finally {
      gate.reject(Error('late native error'))
      await service.close()
    }
  },
)

for (const kind of ['read', 'queued'] as const) {
  it.each(['cancelled', 'timeout', 'worker_lost', 'dispose'])(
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
        const result = turn.execute(
          { script: '1', description: 'test', timeoutMs: 1000 },
          context(),
        )
        await started.promise
        expect(WorkerStub.current).toBeDefined()
        if (reason === 'cancelled') controller.abort()
        if (reason === 'timeout') vi.advanceTimersByTime(1000)
        if (reason === 'worker_lost') WorkerStub.current!.onerror!()
        if (reason === 'dispose') turn.dispose()
        const output = JSON.parse((await result).output)
        expect(output.failure.code).toBe(reason === 'dispose' ? 'cancelled' : reason)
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
    const snapshots = new SnapshotStore()
    const service = harness(snapshots)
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
      const next = await getClip(snapshots, source as never, 'effect', { groups: [] })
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
  const service = harness()
  try {
    const pending = service.call({
      name: 'timeline.insert',
      args: ['/video.mp4', { trackId: t.id, start: 0 }],
      refs: [],
    })
    await entered.promise
    controller.abort()
    await expect(pending).rejects.toBe(service.signal.reason)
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

it('avoids all probes without binary write grants and keeps text operations when codecs are missing', async () => {
  const canvas = vi.fn(),
    video = vi.fn()
  vi.stubGlobal('OffscreenCanvas', canvas)
  vi.stubGlobal('VideoEncoder', { isConfigSupported: video })
  const readOnly = harness(undefined, (n) => n === 'fs.readText')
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
  const service = harness(undefined, () => granted)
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

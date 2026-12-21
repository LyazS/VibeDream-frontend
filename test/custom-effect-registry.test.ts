import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomEffectPackage, CustomEffectRenderRequest } from '@/core/custom-effects/types'
import { createCustomEffectTimelineItem } from '@/core/custom-effects/timelineItem'

const mocks = vi.hoisted(() => ({
  failCompile: false,
  compile: vi.fn<() => Promise<void>>(),
  readPackage: vi.fn(),
  instances: [] as Array<{
    effectPackage: CustomEffectPackage
    ensureCompiled: ReturnType<typeof vi.fn>
    render: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
  }>,
}))

vi.mock('@/core/custom-effects/CustomEffectInstance', () => ({
  CustomEffectInstance: class {
    effectPackage: CustomEffectPackage
    ensureCompiled = vi.fn(async () => {
      await mocks.compile()
      if (mocks.failCompile) throw new Error('compile failed')
    })
    render = vi.fn(async () => undefined)
    dispose = vi.fn(async () => undefined)

    constructor(_gl: WebGL2RenderingContext, effectPackage: CustomEffectPackage) {
      this.effectPackage = effectPackage
      mocks.instances.push(this)
    }
  },
}))

vi.mock('@/core/custom-effects/packageRepository', () => ({
  customEffectPackageRepository: {
    readPackage: mocks.readPackage,
  },
}))

import { CustomEffectRegistry } from '@/core/custom-effects/CustomEffectRegistry'

function createPackage(
  source: string,
  params?: CustomEffectPackage['config']['params'],
): CustomEffectPackage {
  return {
    directoryId: 'dir_effect',
    config: {
      schemaVersion: 3,
      entry: 'main.js',
      files: ['main.js'],
      ...(params ? { params } : {}),
    },
    files: { 'config.json': '{}', 'main.js': source },
  }
}

function createItem() {
  return createCustomEffectTimelineItem({
    effectDirectoryId: 'dir_effect',
    trackId: 'track_effect',
    startFrame: 0,
    durationFrames: 30,
  })
}

describe('CustomEffectRegistry', () => {
  beforeEach(() => {
    mocks.failCompile = false
    mocks.compile.mockReset().mockResolvedValue(undefined)
    mocks.readPackage.mockReset()
    mocks.instances.length = 0
  })

  it('refreshes subject keys independently of texture slots', async () => {
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()
    mocks.readPackage.mockResolvedValueOnce(
      createPackage('v1', { a: { type: 'subjectTrack' }, b: { type: 'texture' } }),
    )
    await registry.ensureInstance(item)
    expect(item.runtime.subjectTrackParamKeys).toEqual(['a'])
    expect(item.runtime.slotParamKeys).toEqual(['b'])
    mocks.readPackage.mockResolvedValueOnce(createPackage('v2'))
    await registry.recompilePackage('dir_effect', [item])
    expect(item.runtime.subjectTrackParamKeys).toEqual([])
    mocks.readPackage.mockRejectedValueOnce(new Error('read failed'))
    await registry.recompilePackage('dir_effect', [item])
    expect(item.runtime.subjectTrackParamKeys).toBeUndefined()
  })

  it('keeps the compiled instance after content changes until recompilePackage is called', async () => {
    mocks.readPackage.mockResolvedValue(createPackage('v1'))
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()

    const first = await registry.ensureInstance(item)
    expect(first.effectPackage.files['main.js']).toBe('v1')
    expect(mocks.readPackage).toHaveBeenCalledOnce()

    // 内容变化不会自动重新读取或替换实例。
    mocks.readPackage.mockResolvedValue(createPackage('v2'))
    const stillFirst = await registry.ensureInstance(item)
    expect(stillFirst).toBe(first)
    expect(mocks.readPackage).toHaveBeenCalledOnce()

    const result = await registry.recompilePackage('dir_effect', [item])

    expect(result).toEqual({
      directoryId: 'dir_effect',
      compiledItemIds: [item.id],
      failures: [],
    })
    expect(mocks.readPackage).toHaveBeenCalledTimes(2)
    expect(first.dispose).toHaveBeenCalledOnce()
    expect(item.runtime.effectInstance?.effectPackage.files['main.js']).toBe('v2')
    expect(item.timelineStatus).toBe('ready')
  })

  it('waits for initial compilation before rereading and for the entire rebuild before rendering', async () => {
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const first = createItem()
    const second = createItem()
    const initial = Promise.withResolvers<void>()
    const last = Promise.withResolvers<void>()
    mocks.compile
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(last.promise)
    mocks.readPackage
      .mockResolvedValueOnce(createPackage('v1'))
      .mockResolvedValueOnce(createPackage('v2'))

    const compiling = registry.ensureInstance(first)
    await vi.waitFor(() => expect(mocks.compile).toHaveBeenCalledOnce())
    const rebuilding = registry.recompilePackage('dir_effect', [first, second])
    const onReady = vi.fn()
    const rendering = registry.ensureInstance(first).then(onReady)
    expect(mocks.readPackage).toHaveBeenCalledOnce()
    initial.resolve()
    await compiling
    await vi.waitFor(() => expect(mocks.compile).toHaveBeenCalledTimes(3))
    expect(first.timelineStatus).toBe('ready')
    expect(second.timelineStatus).toBe('loading')
    expect(onReady).not.toHaveBeenCalled()
    last.resolve()
    await Promise.all([rebuilding, rendering])
    expect(onReady).toHaveBeenCalledWith(first.runtime.effectInstance)
    expect(first.runtime.effectInstance?.effectPackage.files['main.js']).toBe('v2')
    expect(mocks.readPackage).toHaveBeenCalledTimes(2)
  })

  it('caches compile failures until an explicit recompile clears them', async () => {
    mocks.readPackage.mockResolvedValue(createPackage('broken'))
    mocks.failCompile = true
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()

    await expect(registry.ensureInstance(item)).rejects.toThrow('compile failed')
    expect(item.timelineStatus).toBe('error')
    expect(item.runtime.error).toBe('compile failed')
    expect(mocks.instances[0]?.dispose).toHaveBeenCalledOnce()

    mocks.failCompile = false
    await expect(registry.ensureInstance(item)).rejects.toThrow('compile failed')
    expect(mocks.instances).toHaveLength(1)

    const result = await registry.recompilePackage('dir_effect', [item])
    expect(result.compiledItemIds).toEqual([item.id])
    expect(item.timelineStatus).toBe('ready')
    expect(item.runtime.error).toBeUndefined()
    expect(item.runtime.effectInstance?.effectPackage.files['main.js']).toBe('broken')
  })

  it('invalidates prior observations on explicit package recompilation, including failed rebuilds', async () => {
    mocks.readPackage.mockResolvedValue(createPackage('same'))
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()
    await registry.ensureInstance(item)
    expect(item.runtime.recompileId).toBeUndefined()
    await registry.recompilePackage('dir_effect', [item])
    const revision = item.runtime.recompileId
    expect(revision).toBeTruthy()
    await registry.ensureInstance(item)
    expect(item.runtime.recompileId).toBe(revision)
    mocks.failCompile = true
    const result = await registry.recompilePackage('dir_effect', [item])
    expect(result.failures).toHaveLength(1)
    expect(item.runtime.recompileId).not.toBe(revision)
  })

  it('rebuilds previews for each offscreen session and keeps image IDs only for identical packages', async () => {
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()
    const rebuild = () => registry.recompilePackage('dir_effect', [item], 'offscreen')
    const withImage = (value: number) => ({
      ...createPackage('same'),
      files: { ...createPackage('same').files, 'a.png': new Uint8Array([value]) },
    })
    mocks.readPackage
      .mockResolvedValueOnce(withImage(1))
      .mockResolvedValueOnce(withImage(1))
      .mockResolvedValue(withImage(2))
    await rebuild()
    const first = item.runtime.effectInstance
    const version = item.runtime.recompileId
    await rebuild()
    expect(first?.dispose).toHaveBeenCalledOnce()
    expect(item.runtime.effectInstance).not.toBe(first)
    expect(item.runtime.recompileId).toBe(version)
    await rebuild()
    const changed = item.runtime.recompileId
    expect(changed).not.toBe(version)
    mocks.readPackage.mockRejectedValueOnce(new Error('missing shader'))
    expect((await rebuild()).failures).toHaveLength(1)
    expect(item.runtime.recompileId).not.toBe(changed)
    expect(mocks.readPackage).toHaveBeenCalledTimes(4)
  })

  it('recompiles every item sharing the package with one package read', async () => {
    mocks.readPackage.mockResolvedValue(createPackage('v1'))
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const firstItem = createItem()
    const secondItem = createItem()

    await registry.ensureInstance(firstItem)
    await registry.ensureInstance(secondItem)
    expect(mocks.readPackage).toHaveBeenCalledOnce()

    const result = await registry.recompilePackage('dir_effect', [firstItem, secondItem])

    expect(firstItem.runtime.recompileId).toBe(secondItem.runtime.recompileId)
    expect(result.compiledItemIds).toEqual([firstItem.id, secondItem.id])
    expect(result.failures).toEqual([])
    expect(mocks.readPackage).toHaveBeenCalledTimes(2)
    expect(mocks.instances).toHaveLength(4)
  })

  it('records the declared texture params on the item runtime', async () => {
    const slotParams = {
      from: { type: 'texture' as const, default: '' },
      to: { type: 'texture' as const, default: '' },
      mode: {
        type: 'enum' as const,
        default: 'crossfade',
        options: [{ value: 'crossfade', label: '交叉淡化' }],
      },
    }
    mocks.readPackage.mockResolvedValue(createPackage('v1', slotParams))
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()

    expect(item.runtime.slotParamKeys).toBeUndefined()
    await registry.ensureInstance(item)
    expect(item.runtime.slotParamKeys).toEqual(['from', 'to'])

    // 重新编译时按新的 config 重写，槽位被删掉后不会残留旧 key。
    mocks.readPackage.mockResolvedValue(
      createPackage('v2', { from: { type: 'texture', default: '' } }),
    )
    await registry.recompilePackage('dir_effect', [item])
    expect(item.runtime.slotParamKeys).toEqual(['from'])
  })

  it('clears derived texture params when compilation fails', async () => {
    mocks.readPackage.mockResolvedValue(
      createPackage('broken', { from: { type: 'texture', default: '' } }),
    )
    mocks.failCompile = true
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()

    await expect(registry.ensureInstance(item)).rejects.toThrow('compile failed')
    expect(item.timelineStatus).toBe('error')
    expect(item.runtime.slotParamKeys).toBeUndefined()
  })

  it('does not publish a removed instance after async initialization finishes', async () => {
    const pending = Promise.withResolvers<void>()
    mocks.compile.mockReturnValueOnce(pending.promise)
    mocks.readPackage.mockResolvedValue(createPackage('first'))
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()
    const first = registry.ensureInstance(item)
    await vi.waitFor(() => expect(mocks.compile).toHaveBeenCalledOnce())
    registry.disposeItem(item.id)
    expect(mocks.instances[0].dispose).toHaveBeenCalledOnce()
    const replacement = await registry.ensureInstance(item)
    pending.resolve()
    await expect(first).rejects.toThrow(/已失效/)
    expect(mocks.instances[0].dispose).toHaveBeenCalledOnce()
    expect(item.runtime.effectInstance).toBe(replacement)
    expect(item.timelineStatus).toBe('ready')
    registry.dispose()
  })

  it('discards a package read after project reset and ignores a removed item during a rebuild', async () => {
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()
    const pending = Promise.withResolvers<CustomEffectPackage>()
    mocks.readPackage.mockReturnValueOnce(pending.promise).mockResolvedValue(createPackage('new'))
    const reading = registry.recompilePackage('dir_effect', [item])
    await vi.waitFor(() => expect(mocks.readPackage).toHaveBeenCalledOnce())
    registry.dispose()
    pending.resolve(createPackage('old'))
    await expect(reading).rejects.toThrow(/已取消/)
    expect(mocks.instances).toHaveLength(0)
    const other = createItem()
    const rebuilding = registry.recompilePackage('dir_effect', [item, other])
    registry.disposeItem(item.id)
    expect((await rebuilding).compiledItemIds).toEqual([other.id])
    expect(item.runtime.effectInstance).toBeUndefined()
    expect(other.runtime.effectInstance?.effectPackage.files['main.js']).toBe('new')
    registry.dispose()
  })

  it('shares a snapshot with an independent offscreen instance and drops a failed render', async () => {
    const preview = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const offscreen = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()
    const clone = createItem()
    mocks.readPackage.mockResolvedValue(createPackage('content', { from: { type: 'texture' } }))
    const result = await preview.recompilePackage(item.effectDirectoryId, [item], 'offscreen')
    const instance = await offscreen.ensureInstance(clone, result.snapshot)
    expect(instance.effectPackage).toBe(item.runtime.effectInstance?.effectPackage)
    expect(instance).not.toBe(item.runtime.effectInstance)
    expect(mocks.readPackage).toHaveBeenCalledOnce()
    mocks.instances[1].render.mockRejectedValueOnce(new Error('oops'))
    await expect(
      offscreen.render(clone, { timing: { timelineFrame: 15 } } as CustomEffectRenderRequest),
    ).rejects.toThrow(/15.*oops/)
    expect(clone.runtime.effectInstance).toBeUndefined()
    expect(clone.runtime.slotParamKeys).toBeUndefined()
    expect(clone.timelineStatus).toBe('error')
    await expect(offscreen.ensureInstance(clone)).rejects.toThrow(/oops/)
    expect(item.timelineStatus).toBe('ready')
    expect(mocks.instances[1].dispose).toHaveBeenCalledOnce()
    preview.dispose()
    offscreen.dispose()
  })
})

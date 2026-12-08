import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomEffectPackage } from '@/core/custom-effects/types'
import { createCustomEffectTimelineItem } from '@/core/custom-effects/timelineItem'

const mocks = vi.hoisted(() => ({
  failCompile: false,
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
      schemaVersion: 2,
      entry: 'main.lua',
      files: ['main.lua'],
      ...(params ? { params } : {}),
    },
    files: { 'config.json': '{}', 'main.lua': source },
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
    mocks.readPackage.mockReset()
    mocks.instances.length = 0
  })

  it('keeps the compiled instance after content changes until recompilePackage is called', async () => {
    mocks.readPackage.mockResolvedValue(createPackage('v1'))
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()

    const first = await registry.ensureInstance(item)
    expect(first.effectPackage.files['main.lua']).toBe('v1')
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
    expect(item.runtime.effectInstance?.effectPackage.files['main.lua']).toBe('v2')
    expect(item.timelineStatus).toBe('ready')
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
    expect(item.runtime.effectInstance?.effectPackage.files['main.lua']).toBe('broken')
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

  it('keeps the texture params known even when the compile fails', async () => {
    mocks.readPackage.mockResolvedValue(
      createPackage('broken', { from: { type: 'texture', default: '' } }),
    )
    mocks.failCompile = true
    const registry = new CustomEffectRegistry({} as WebGL2RenderingContext)
    const item = createItem()

    await expect(registry.ensureInstance(item)).rejects.toThrow('compile failed')
    // 项进入 error（不参与接管），但「这条包声明了哪些槽位」仍是事实。
    expect(item.timelineStatus).toBe('error')
    expect(item.runtime.slotParamKeys).toEqual(['from'])
  })
})

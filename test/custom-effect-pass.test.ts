import { describe, expect, it, vi } from 'vitest'
import { CustomEffectPass } from '@/core/webgl2/passes/CustomEffectPass'
import { createCustomEffectTimelineItem } from '@/core/custom-effects/timelineItem'
import type { CustomEffectRegistry } from '@/core/custom-effects/CustomEffectRegistry'
import type { RenderPassContext } from '@/core/webgl2/renderchain/RenderPassContext'

function createContext() {
  const readTexture = { id: 'read-texture' }
  const writeFramebuffer = { id: 'write-framebuffer' }
  const targets = {
    swapMainTarget: vi.fn(),
    copyMainReadToWrite: vi.fn(),
    mainTarget: {
      read: { texture: readTexture },
      write: { framebuffer: writeFramebuffer },
    },
  }

  return {
    readTexture,
    writeFramebuffer,
    targets,
    ctx: {
      targets,
      frame: 20,
      fps: 30,
      canvasWidth: 320,
      canvasHeight: 180,
    } as unknown as RenderPassContext,
  }
}

function createPass(
  item: ReturnType<typeof createCustomEffectTimelineItem>,
  registry: { render: unknown },
) {
  return new CustomEffectPass(item, registry as unknown as CustomEffectRegistry, {
    bindSlots: () => ({ hostTextures: new Map(), states: {} }),
  })
}

describe('CustomEffectPass', () => {
  it('binds mainTarget.read as MAIN_INPUT and mainTarget.write as output', async () => {
    const item = createCustomEffectTimelineItem({
      effectDirectoryId: 'dir_effect',
      trackId: 'track_effect',
      startFrame: 10,
      durationFrames: 20,
    })
    const render = vi.fn().mockResolvedValue(undefined)
    const pass = createPass(item, { render })
    const { ctx, targets, readTexture, writeFramebuffer } = createContext()

    await pass.render(ctx)

    expect(targets.swapMainTarget).toHaveBeenCalledOnce()
    expect(render).toHaveBeenCalledOnce()
    expect(render.mock.calls[0][1]).toMatchObject({
      inputTexture: readTexture,
      outputFramebuffer: writeFramebuffer,
      width: 320,
      height: 180,
      timing: {
        timelineFrame: 20,
        frame: 10,
        durationFrames: 20,
        fps: 30,
        time: 10 / 30,
        duration: 20 / 30,
      },
    })
    expect(render.mock.calls[0][1].timing.progress).toBeCloseTo(10 / 19, 6)
  })

  it('passes through repeated failures and retries after params or compile state change', async () => {
    const item = createCustomEffectTimelineItem({
      effectDirectoryId: 'dir_effect',
      trackId: 'track_effect',
      startFrame: 10,
      durationFrames: 20,
    })
    const render = vi.fn().mockRejectedValue(new Error('shader compile failed'))
    const pass = createPass(item, { render })
    const { ctx, targets } = createContext()
    item.timelineStatus = 'error'
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(pass.render(ctx)).resolves.toBeUndefined()
    expect(targets.swapMainTarget).toHaveBeenCalledOnce()
    expect(targets.copyMainReadToWrite).toHaveBeenCalledOnce()
    expect(render).toHaveBeenCalledOnce()
    expect(errorSpy).toHaveBeenCalledOnce()

    // Same params: keep passthrough without re-running the effect.
    await expect(pass.render(ctx)).resolves.toBeUndefined()
    expect(targets.swapMainTarget).toHaveBeenCalledTimes(2)
    expect(targets.copyMainReadToWrite).toHaveBeenCalledOnce()
    expect(render).toHaveBeenCalledOnce()
    expect(errorSpy).toHaveBeenCalledOnce()

    // Params change: allow one retry.
    item.effectParams = { intensity: 0.5 }
    await expect(pass.render(ctx)).resolves.toBeUndefined()
    expect(render).toHaveBeenCalledTimes(2)
    expect(targets.copyMainReadToWrite).toHaveBeenCalledTimes(2)
    expect(errorSpy).toHaveBeenCalledTimes(2)

    // Manual recompile resets status to loading; a successful render clears the failure.
    render.mockResolvedValue(undefined)
    item.timelineStatus = 'loading'
    await expect(pass.render(ctx)).resolves.toBeUndefined()
    expect(render).toHaveBeenCalledTimes(3)
    expect(targets.copyMainReadToWrite).toHaveBeenCalledTimes(2)
    expect(errorSpy).toHaveBeenCalledTimes(2)

    errorSpy.mockRestore()
  })

  it('injects resolved slot bindings into the render request', async () => {
    const item = createCustomEffectTimelineItem({
      effectDirectoryId: 'dir_effect',
      trackId: 'track_effect',
      startFrame: 10,
      durationFrames: 20,
    })
    const render = vi.fn().mockResolvedValue(undefined)
    const bindSlots = vi.fn(() => ({
      hostTextures: new Map([['from', { texture: {}, width: 640, height: 360 }]]),
      states: {
        from: { assigned: true, active: true, width: 640, height: 360 },
      },
    }))
    const pass = new CustomEffectPass(item, { render } as unknown as CustomEffectRegistry, {
      bindSlots,
    })
    const { ctx } = createContext()
    const bindings = [{ paramKey: 'from', sourceItemId: 'clip_a' }] as const

    await pass.render(ctx, bindings)

    expect(bindSlots).toHaveBeenCalledOnce()
    expect(bindSlots.mock.calls[0][0]).toMatchObject({ bindings })
    expect(render.mock.calls[0][1].slots.states.from.width).toBe(640)
  })
})

it('passes the last active timeline frame to subject sampling and keeps references out of JavaScript params', async () => {
  const item = createCustomEffectTimelineItem({
    effectDirectoryId: 'dir',
    trackId: 'effect',
    startFrame: 19,
    durationFrames: 1,
    effectParams: {
      target: { clipId: 'a' },
      removed: { clipId: 'old' },
      slot: 'texture',
      scale: 1.2,
    },
  })
  item.runtime.subjectTrackParamKeys = ['target']
  const render = vi.fn()
  const resolve = vi.fn(() => ({
    current: { target: { assigned: false, active: false } as const },
    sampleAt: vi.fn(),
  }))
  const pass = new CustomEffectPass(
    item,
    { render } as unknown as CustomEffectRegistry,
    { bindSlots: vi.fn() },
    resolve,
  )
  const { ctx } = createContext()
  await pass.render(ctx)
  expect(resolve).toHaveBeenCalledWith(ctx, 19)
  expect(render.mock.calls[0][1].params).toEqual({ slot: 'texture', scale: 1.2 })
  expect(render.mock.calls[0][1].subjectTracks.current.target).toEqual({
    assigned: false,
    active: false,
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { MediaType } from '@/core/mediaitem/types'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { RenderPassContext } from '@/core/webgl2/renderchain/RenderPassContext'
import { ItemPassBuilder } from '@/core/webgl2/chains/ItemPassBuilder'
import { RotateSourcePass } from '@/core/webgl2/passes/RotateSourcePass'
import { SlotTextureBinder } from '@/core/webgl2/renderer/SlotTextureBinder'

// 槽位绑定只依赖时间轴类型判定；避免加载查询模块背后的 UI/存储依赖链。
vi.mock('@/core/timelineitem/queries', () => ({
  TimelineItemQueries: {
    isVideoTimelineItem: (item: { mediaType?: string }) => item.mediaType === 'video',
    isImageTimelineItem: (item: { mediaType?: string }) => item.mediaType === 'image',
    getResolvedRenderConfig: () => ({ visual: { width: 1920, height: 1080 } }),
  },
}))

function videoItem(
  options: { id?: string; trackId?: string; start?: number; end?: number } = {},
): UnifiedTimelineItemData<'video'> {
  const start = options.start ?? 0
  const end = options.end ?? 150
  return {
    id: options.id ?? 'clip_a',
    mediaItemId: 'media_a',
    mediaType: 'video',
    trackId: options.trackId ?? 'track_video',
    timeRange: {
      timelineStartTime: start,
      timelineEndTime: end,
      clipStartTime: 0,
      clipEndTime: end - start,
    },
  } as unknown as UnifiedTimelineItemData<'video'>
}

const renderConfig = { visual: { width: 1920, height: 1080 } }

describe('ItemPassBuilder pass splitting', () => {
  function createBuilder() {
    return new ItemPassBuilder({
      programs: { createProgram: () => ({}) as WebGLProgram },
      targets: {
        ensureRenderTarget: vi.fn(),
        releaseRenderTarget: vi.fn(),
      },
      getMediaItem: () => undefined,
    })
  }

  it('exposes the rotate pass with the existing texture id naming', () => {
    const item = videoItem()
    const built = createBuilder().buildRotatePass({
      prefix: `item:${item.id}`,
      item,
      getSourceTextureId: () => `source:${item.id}`,
      getRenderConfig: () => renderConfig as never,
    })

    expect(built.pass.id).toBe('item:clip_a:rotate')
    expect(built.outputTextureId).toBe('item:clip_a:rotated')
  })

  it('keeps build() behavior identical to rotate + item-local', () => {
    const item = videoItem()
    const options = {
      prefix: `item:${item.id}`,
      item,
      getSourceTextureId: () => `source:${item.id}`,
      getRenderConfig: () => renderConfig as never,
    }
    const builder = createBuilder()
    const full = builder.build(options)
    const rotate = builder.buildRotatePass(options)
    const local = builder.buildItemLocalPass(options, rotate.outputTextureId)

    expect(full.passes.map((pass) => pass.id)).toEqual([rotate.pass.id, local.pass.id])
    expect(full.outputTextureId).toBe(local.outputTextureId)
    expect(full.outputTextureId).toBe('item:clip_a:item-local')
  })
})

describe('SlotTextureBinder', () => {
  function createBinder(options: { visible?: boolean } = {}) {
    const textures = new Map<string, { texture: unknown; width: number; height: number }>()
    // rotate pass 需要读到源纹理；源上传由 SourceTextureUploader 负责，这里预置一份。
    textures.set('source:clip_a', { texture: {}, width: 1920, height: 1080 })
    const ensureRenderTarget = vi.fn((textureId: string, width: number, height: number) => {
      const texture = { textureId }
      textures.set(textureId, { texture, width, height })
      return { framebuffer: {}, texture, textureId, width, height }
    })
    const gl = {
      bindFramebuffer: vi.fn(),
      viewport: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      useProgram: vi.fn(),
      activeTexture: vi.fn(),
      bindTexture: vi.fn(),
      uniform1i: vi.fn(),
      uniform2f: vi.fn(),
      getUniformLocation: vi.fn(() => ({})),
      drawArrays: vi.fn(),
    }
    const runtime = {
      programs: { createProgram: () => ({}) as WebGLProgram },
      targets: { ensureRenderTarget, releaseRenderTarget: vi.fn() },
      textures: {
        get: (id: string) => textures.get(id),
        ensureTexture: (id: string, width: number, height: number) => {
          const resource = { id, texture: {}, width, height }
          textures.set(id, resource)
          return resource
        },
        remove: vi.fn(),
      },
      bindUnitQuad: vi.fn(),
    } as unknown as ConstructorParameters<typeof SlotTextureBinder>[0]['runtime']

    const sourceUploader = {
      ensureTextureForItem: vi.fn((item: { id: string }) => `source:${item.id}`),
      getTextureIdForItem: (itemId: string) => `source:${itemId}`,
    }

    const binder = new SlotTextureBinder({
      runtime,
      sourceUploader,
      getMediaItem: () => undefined,
      getTrack: () => (options.visible === false ? { isVisible: false } : { isVisible: true }),
    })

    const video = videoItem()
    const ctx = {
      gl,
      runtime,
      textures: runtime.textures,
      targets: runtime.targets,
      frame: 30,
      fps: 30,
      canvasWidth: 1920,
      canvasHeight: 1080,
      visualFrames: new Map(),
      getTimelineItem: (itemId: string) =>
        itemId === video.id ? (video as unknown as UnifiedTimelineItemData<MediaType>) : undefined,
      getTrack: () => ({ isVisible: true }),
    } as unknown as RenderPassContext

    return { binder, ctx, ensureRenderTarget, sourceUploader, video }
  }

  it('binds the rotated source texture and reports slot state', () => {
    const { binder, ctx } = createBinder()

    const result = binder.bindSlots({
      bindings: [{ paramKey: 'from', sourceItemId: 'clip_a' }],
      ctx,
      visualFrames: ctx.visualFrames,
    })

    expect(result.states.from).toMatchObject({
      assigned: true,
      active: true,
      width: 1920,
      height: 1080,
    })
    expect(result.hostTextures.get('from')?.width).toBe(1920)
  })

  it('falls back to a 1x1 transparent texture when the slot cannot resolve', () => {
    const { binder, ctx, ensureRenderTarget } = createBinder()

    const result = binder.bindSlots({
      bindings: [
        { paramKey: 'from', sourceItemId: 'clip_missing' },
        { paramKey: 'to', sourceItemId: null },
      ],
      ctx,
      visualFrames: ctx.visualFrames,
    })

    expect(result.states.from).toMatchObject({ assigned: true, active: false, width: 1, height: 1 })
    expect(result.states.to).toMatchObject({ assigned: false, active: false })
    expect(result.hostTextures.get('from')?.width).toBe(1)
    expect(result.hostTextures.get('to')?.width).toBe(1)
    // 失效槽位不应该为源片段创建 rotate target。
    expect(ensureRenderTarget).not.toHaveBeenCalled()
  })

  it('falls back when the playhead is outside the source clip or the track is hidden', () => {
    const { binder, ctx } = createBinder()
    const outside = binder.bindSlots({
      bindings: [{ paramKey: 'from', sourceItemId: 'clip_a' }],
      ctx: { ...ctx, frame: 400 } as RenderPassContext,
      visualFrames: ctx.visualFrames,
    })
    expect(outside.states.from.active).toBe(false)

    const hiddenBinder = createBinder({ visible: false })
    const hidden = hiddenBinder.binder.bindSlots({
      bindings: [{ paramKey: 'from', sourceItemId: 'clip_a' }],
      ctx: hiddenBinder.ctx,
      visualFrames: hiddenBinder.ctx.visualFrames,
    })
    expect(hidden.states.from).toMatchObject({ assigned: true, active: false })
  })

  it('resolves the selected boundary end frame so takeover keeps the preview', () => {
    const { binder, ctx } = createBinder()
    const endFrame = 150

    // 选中片段的结束帧：可见性筛选仍保留它，槽位解析必须拿到同一帧的画面。
    const boundaryCtx = {
      ...ctx,
      frame: endFrame,
      selectedBoundaryItemId: 'clip_a',
    } as RenderPassContext
    const bound = binder.bindSlots({
      bindings: [{ paramKey: 'from', sourceItemId: 'clip_a' }],
      ctx: boundaryCtx,
      visualFrames: boundaryCtx.visualFrames,
    })
    expect(bound.states.from).toMatchObject({ assigned: true, active: true, width: 1920 })

    // 没有结束帧例外时仍然按右开区间处理。
    binder.beginRender()
    const plainCtx = {
      ...ctx,
      frame: endFrame,
      selectedBoundaryItemId: null,
    } as RenderPassContext
    const fallback = binder.bindSlots({
      bindings: [{ paramKey: 'from', sourceItemId: 'clip_a' }],
      ctx: plainCtx,
      visualFrames: plainCtx.visualFrames,
    })
    expect(fallback.states.from).toMatchObject({ assigned: true, active: false, width: 1 })
  })

  it('runs the rotate blit once per render across slots and effects', () => {
    const { binder, ctx } = createBinder()
    const renderSpy = vi.spyOn(RotateSourcePass.prototype, 'render')

    binder.beginRender()
    // 同一效果的 from / to 指向同一片段。
    binder.bindSlots({
      bindings: [
        { paramKey: 'from', sourceItemId: 'clip_a' },
        { paramKey: 'to', sourceItemId: 'clip_a' },
      ],
      ctx,
      visualFrames: ctx.visualFrames,
    })
    expect(renderSpy).toHaveBeenCalledTimes(1)

    // 同一次渲染里另一个效果也引用该片段：直接复用本轮结果。
    binder.bindSlots({
      bindings: [{ paramKey: 'from', sourceItemId: 'clip_a' }],
      ctx,
      visualFrames: ctx.visualFrames,
    })
    expect(renderSpy).toHaveBeenCalledTimes(1)

    // 下一轮渲染是同一个帧号也要重新执行：暂停时预览循环会反复渲染同一帧，
    // 复用上一轮结果会把播放头停住期间的编辑固化。
    binder.beginRender()
    binder.bindSlots({
      bindings: [{ paramKey: 'from', sourceItemId: 'clip_a' }],
      ctx,
      visualFrames: ctx.visualFrames,
    })
    expect(renderSpy).toHaveBeenCalledTimes(2)

    renderSpy.mockRestore()
  })

  it('caches a failed slot resolution only within the same render', () => {
    const { binder, ctx } = createBinder()
    const getTimelineItem = vi.fn(() => undefined)
    const failingCtx = { ...ctx, getTimelineItem } as RenderPassContext

    binder.beginRender()
    const result = binder.bindSlots({
      bindings: [
        { paramKey: 'from', sourceItemId: 'clip_missing' },
        { paramKey: 'to', sourceItemId: 'clip_missing' },
      ],
      ctx: failingCtx,
      visualFrames: failingCtx.visualFrames,
    })

    expect(result.states.from.active).toBe(false)
    expect(result.states.to.active).toBe(false)
    // 同一次渲染内同一片段只解析一次，失败结果也复用。
    expect(getTimelineItem).toHaveBeenCalledTimes(1)
  })

  it('retries a transiently failed slot on the next render at the same frame', () => {
    const { binder, ctx } = createBinder()

    // 首轮：源视频帧还没解码出来，绑定按透明黑处理。
    binder.beginRender()
    const pending = binder.bindSlots({
      bindings: [{ paramKey: 'from', sourceItemId: 'clip_a' }],
      ctx: { ...ctx, getTimelineItem: () => undefined } as RenderPassContext,
      visualFrames: ctx.visualFrames,
    })
    expect(pending.states.from).toMatchObject({ assigned: true, active: false, width: 1 })

    // 暂停在同一帧，下一轮渲染拿到解码结果后必须重新解析，而不是复用失败结果。
    binder.beginRender()
    const recovered = binder.bindSlots({
      bindings: [{ paramKey: 'from', sourceItemId: 'clip_a' }],
      ctx,
      visualFrames: ctx.visualFrames,
    })
    expect(recovered.states.from).toMatchObject({ active: true, width: 1920, height: 1080 })
  })

  it('reuses the rotate pass across slots until the source disappears', () => {
    const { binder, ctx } = createBinder()
    const buildRotateSpy = vi.spyOn(ItemPassBuilder.prototype, 'buildRotatePass')

    binder.bindSlots({
      bindings: [
        { paramKey: 'from', sourceItemId: 'clip_a' },
        { paramKey: 'to', sourceItemId: 'clip_a' },
      ],
      ctx,
      visualFrames: ctx.visualFrames,
    })
    expect(buildRotateSpy).toHaveBeenCalledTimes(1)

    binder.retainSources(new Set())
    binder.bindSlots({
      bindings: [{ paramKey: 'from', sourceItemId: 'clip_a' }],
      ctx,
      visualFrames: ctx.visualFrames,
    })
    expect(buildRotateSpy).toHaveBeenCalledTimes(2)

    buildRotateSpy.mockRestore()
  })
})

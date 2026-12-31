import { abortable } from '@/core/utils/abortable'
import type {
  BlendEquation,
  BlendFactor,
  BlendState,
  BufferDataType,
  BufferResource,
  ColorFormat,
  ColorSpace,
  DepthFormat,
  DepthFunc,
  DrawMeshCommand,
  DrawTextCommand,
  ExecuteGraphOptions,
  MaterialDefinition,
  MaterialId,
  MeshResource,
  RenderGraph,
  RenderPass,
  RenderResource,
  RenderTargetResource,
  SamplerTextureReference,
  UniformBindings,
  VertexAttributeLayout,
} from './types'
import { collectLiveResources } from './graph'
import { TextRenderer, type TextCellDraw } from './text-renderer'
import { VectorRenderer } from '../vector/renderer'

interface CachedTarget {
  texture: WebGLTexture
  framebuffer: WebGLFramebuffer
  depthRenderbuffer?: WebGLRenderbuffer
  depthTexture?: WebGLTexture
  width: number
  height: number
  fingerprint: string
  mipmaps: boolean
  depthClear?: number
}

interface CachedBuffer {
  buffer: WebGLBuffer
  fingerprint: string
  capacity: number
  type: BufferDataType
}

interface CachedProgram {
  program: WebGLProgram
  vertex: string
  fragment: string
}

interface GLStateSnapshot {
  framebuffer: WebGLFramebuffer | null
  viewport: Int32Array
  program: WebGLProgram | null
  vertexArray: WebGLVertexArrayObject | null
  activeTexture: number
  textureBindings: Array<WebGLTexture | null>
  arrayBuffer: WebGLBuffer | null
  elementArrayBuffer: WebGLBuffer | null
  blendEnabled: boolean
  blendSrcRGB: number
  blendDstRGB: number
  blendSrcAlpha: number
  blendDstAlpha: number
  blendEquationRGB: number
  blendEquationAlpha: number
  blendColor: Float32Array
  depthEnabled: boolean
  depthFunc: number
  depthMask: boolean
  clearColor: Float32Array
  clearDepth: number
  cullEnabled: boolean
  cullFace: number
  frontFace: number
  polygonOffsetFillEnabled: boolean
  polygonOffsetFactor: number
  polygonOffsetUnits: number
  unpackAlignment: number
  unpackFlipY: boolean
  packAlignment: number
}

const TEXTURE_STATE_UNITS = 8

function isTextureReference(value: unknown): value is SamplerTextureReference {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as { name?: unknown }).name === 'string'
  )
}

interface TextureFormatInfo {
  internalFormat: number
  format: number
  type: number
  /** 上传数组时使用的类型；16F 纹理用 FLOAT 接收 Float32Array。 */
  uploadType: number
}

function formatInfo(format: ColorFormat, colorSpace?: ColorSpace): TextureFormatInfo {
  switch (format) {
    case 'rgba8':
      return {
        internalFormat:
          colorSpace === 'srgb'
            ? WebGL2RenderingContext.SRGB8_ALPHA8
            : WebGL2RenderingContext.RGBA8,
        format: WebGL2RenderingContext.RGBA,
        type: WebGL2RenderingContext.UNSIGNED_BYTE,
        uploadType: WebGL2RenderingContext.UNSIGNED_BYTE,
      }
    case 'r8':
      return {
        internalFormat: WebGL2RenderingContext.R8,
        format: WebGL2RenderingContext.RED,
        type: WebGL2RenderingContext.UNSIGNED_BYTE,
        uploadType: WebGL2RenderingContext.UNSIGNED_BYTE,
      }
    case 'rgba16f':
      return {
        internalFormat: WebGL2RenderingContext.RGBA16F,
        format: WebGL2RenderingContext.RGBA,
        type: WebGL2RenderingContext.HALF_FLOAT,
        uploadType: WebGL2RenderingContext.FLOAT,
      }
    case 'rgba32f':
      return {
        internalFormat: WebGL2RenderingContext.RGBA32F,
        format: WebGL2RenderingContext.RGBA,
        type: WebGL2RenderingContext.FLOAT,
        uploadType: WebGL2RenderingContext.FLOAT,
      }
    case 'r16f':
      return {
        internalFormat: WebGL2RenderingContext.R16F,
        format: WebGL2RenderingContext.RED,
        type: WebGL2RenderingContext.HALF_FLOAT,
        uploadType: WebGL2RenderingContext.FLOAT,
      }
  }
}

function depthFormatInfo(
  format: DepthFormat,
): Pick<TextureFormatInfo, 'internalFormat' | 'format' | 'type'> {
  switch (format) {
    case 'depth16':
      return {
        internalFormat: WebGL2RenderingContext.DEPTH_COMPONENT16,
        format: WebGL2RenderingContext.DEPTH_COMPONENT,
        type: WebGL2RenderingContext.UNSIGNED_SHORT,
      }
    case 'depth32f':
      return {
        internalFormat: WebGL2RenderingContext.DEPTH_COMPONENT32F,
        format: WebGL2RenderingContext.DEPTH_COMPONENT,
        type: WebGL2RenderingContext.FLOAT,
      }
    case 'depth24':
      return {
        internalFormat: WebGL2RenderingContext.DEPTH_COMPONENT24,
        format: WebGL2RenderingContext.DEPTH_COMPONENT,
        type: WebGL2RenderingContext.UNSIGNED_INT,
      }
  }
}

function mipLevelCount(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(width, height))) + 1
}

/**
 * 自定义效果首版执行器。
 *
 * - 与 LightCut 主渲染共用 WebGL2RenderingContext
 * - 只拥有 Graph 内部 target/program/buffer/VAO
 * - 宿主输入纹理和宿主输出 framebuffer 由调用方持有，执行器不释放
 * - 每次 execute 结束恢复调用前的 WebGL 状态
 */
export class WebGLExecutor {
  private readonly targets = new Map<string, CachedTarget>()
  private readonly programs = new Map<MaterialId, CachedProgram>()
  private readonly buffers = new Map<string, CachedBuffer>()
  private readonly meshes = new Map<string, { vao: WebGLVertexArrayObject; meshId: string }>()
  private readonly externalTextures = new Map<
    string,
    { texture: WebGLTexture; fingerprint: string }
  >()
  private anisotropyExtension:
    | { TEXTURE_MAX_ANISOTROPY_EXT: number; MAX_TEXTURE_MAX_ANISOTROPY_EXT: number }
    | null
    | undefined
  private maxAnisotropy: number | undefined
  private readonly textRenderer: TextRenderer
  private readonly vectorRenderer: VectorRenderer
  private destroyed = false

  private readonly maxTextureSize: number

  constructor(private readonly gl: WebGL2RenderingContext) {
    if (!gl) throw new Error('自定义效果需要可用的 WebGL2 上下文')
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    this.textRenderer = new TextRenderer(gl)
    this.vectorRenderer = new VectorRenderer(gl)
  }

  /** 校验全部已声明的材质，绘制时直接复用链接成功的 Program。 */
  preparePrograms(materials: ReadonlyMap<MaterialId, MaterialDefinition>): void {
    if (this.destroyed) throw new Error('自定义效果执行器已销毁')
    for (const id of materials.keys()) this.getProgram(id, materials)
  }

  async execute(graph: RenderGraph, options: ExecuteGraphOptions): Promise<void> {
    if (this.destroyed) throw new Error('自定义效果执行器已销毁')
    const { signal } = options
    signal?.throwIfAborted()
    const state = this.captureState()

    try {
      // 只为本帧真正被引用的资源准备 GPU 对象；上一帧遗留的孤儿对象在这里回收。
      const live = collectLiveResources(graph)
      this.ensureTargets(graph, options.width, options.height, live)
      await this.ensureExternalTextures(graph, live, signal)
      signal?.throwIfAborted()
      if (this.destroyed) throw new Error('自定义效果执行器已销毁')
      this.pruneUnusedMeshes(live)
      this.pruneUnusedPrograms(graph)
      this.ensureBuffers(graph, live)

      for (const pass of graph.passes) {
        await this.executePass(pass, graph, options)
        signal?.throwIfAborted()
        if (this.destroyed) throw new Error('自定义效果执行器已销毁')
      }
    } finally {
      if (!this.destroyed) this.restoreState(state)
    }
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    const gl = this.gl

    for (const target of this.targets.values()) {
      gl.deleteFramebuffer(target.framebuffer)
      gl.deleteTexture(target.texture)
      if (target.depthRenderbuffer) gl.deleteRenderbuffer(target.depthRenderbuffer)
      if (target.depthTexture) gl.deleteTexture(target.depthTexture)
    }
    for (const program of this.programs.values()) gl.deleteProgram(program.program)
    for (const buffer of this.buffers.values()) gl.deleteBuffer(buffer.buffer)
    for (const mesh of this.meshes.values()) gl.deleteVertexArray(mesh.vao)
    for (const external of this.externalTextures.values()) gl.deleteTexture(external.texture)

    this.targets.clear()
    this.programs.clear()
    this.buffers.clear()
    this.meshes.clear()
    this.externalTextures.clear()
    this.textRenderer.destroy()
    this.vectorRenderer.destroy()
  }

  private async executePass(
    pass: RenderPass,
    graph: RenderGraph,
    options: ExecuteGraphOptions,
  ): Promise<void> {
    const gl = this.gl
    const targetId = pass.writes[0] ?? pass.colors[0]?.resource
    const outputResource = targetId ? graph.resources.get(targetId) : undefined
    const isHostOutput = outputResource?.kind === 'output-target'
    const target = isHostOutput || !targetId ? undefined : this.targets.get(targetId)

    if (!isHostOutput && targetId && !target) {
      throw new Error(`Pass ${pass.id} 缺少输出 target: ${targetId}`)
    }

    // 防止上一 pass 的采样绑定仍指向当前输出纹理，形成反馈环。
    this.clearTextureBindings()

    gl.bindFramebuffer(
      gl.FRAMEBUFFER,
      isHostOutput ? options.outputFramebuffer : target!.framebuffer,
    )
    gl.viewport(0, 0, target?.width ?? options.width, target?.height ?? options.height)
    this.configureBlend(undefined)
    this.configureDepth(pass, target)
    this.configureRaster(pass)
    this.clearAttachments(pass, target)

    const passWidth = target?.width ?? options.width
    const passHeight = target?.height ?? options.height
    const time = options.time
    for (let index = 0; index < pass.commands.length; ) {
      options.signal?.throwIfAborted()
      if (this.destroyed) return
      const command = pass.commands[index]
      if (command.type === 'text') {
        const key = command
        const cells: TextCellDraw[] = []
        while (index < pass.commands.length && pass.commands[index].type === 'text') {
          const text = pass.commands[index++] as DrawTextCommand
          if (text.enabled === false) continue
          const layout = graph.resources.get(text.layout)
          if (!layout || layout.kind !== 'text-layout') {
            throw new Error(`缺少 Text 布局: ${text.layout}`)
          }
          cells.push({ layout, blend: text.blend })
        }
        await this.textRenderer.renderBatch(
          cells,
          graph,
          passWidth,
          passHeight,
          key,
          options.signal,
        )
        continue
      }
      if (command.type === 'glyph-run') {
        const run = graph.resources.get(command.run)
        if (!run || run.kind !== 'glyph-run') {
          throw new Error(`缺少 GlyphRun: ${command.run}`)
        }
        index += 1
        if (command.enabled !== false) {
          await this.textRenderer.renderGlyphRun(
            run,
            graph,
            passWidth,
            passHeight,
            command.blend ?? 'premultiplied',
            command,
            options.signal,
          )
        }
        continue
      }

      index += 1
      if (command.type === 'clear') {
        gl.clearColor(...command.color)
        gl.clear(gl.COLOR_BUFFER_BIT)
        continue
      }
      if (command.enabled === false) continue
      if (command.type === 'vector') {
        const resource = graph.resources.get(command.document)
        if (!resource || resource.kind !== 'vector') {
          throw new Error(`缺少 Vector 文档: ${command.document}`)
        }
        command.compiledPlan = await this.vectorRenderer.render(
          resource.document.scene(command.width ?? passWidth, command.height ?? passHeight, time),
          passWidth,
          passHeight,
          command.transform,
          command.opacity,
          options.signal,
        )
        continue
      }
      this.executeMesh(command, graph, options)
    }

    options.signal?.throwIfAborted()
    if (target?.mipmaps) this.regenerateTargetMipmaps(target)
  }

  private regenerateTargetMipmaps(target: CachedTarget): void {
    const gl = this.gl
    // generateMipmap 不能在目标纹理仍绑定到当前 framebuffer 时调用。
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindTexture(gl.TEXTURE_2D, target.texture)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.bindTexture(gl.TEXTURE_2D, null)
  }

  private clearTextureBindings(): void {
    const gl = this.gl
    for (let index = 0; index < TEXTURE_STATE_UNITS; index += 1) {
      gl.activeTexture(gl.TEXTURE0 + index)
      gl.bindTexture(gl.TEXTURE_2D, null)
    }
    gl.activeTexture(gl.TEXTURE0)
  }

  private captureState(): GLStateSnapshot {
    const gl = this.gl
    const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE) as number
    const textureBindings: Array<WebGLTexture | null> = []
    for (let index = 0; index < TEXTURE_STATE_UNITS; index += 1) {
      gl.activeTexture(gl.TEXTURE0 + index)
      textureBindings.push(gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null)
    }
    gl.activeTexture(activeTexture)

    return {
      framebuffer: gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null,
      viewport: new Int32Array(gl.getParameter(gl.VIEWPORT) as Int32Array),
      program: gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null,
      vertexArray: gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null,
      activeTexture,
      textureBindings,
      arrayBuffer: gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null,
      elementArrayBuffer: gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING) as WebGLBuffer | null,
      blendEnabled: gl.isEnabled(gl.BLEND),
      blendSrcRGB: gl.getParameter(gl.BLEND_SRC_RGB) as number,
      blendDstRGB: gl.getParameter(gl.BLEND_DST_RGB) as number,
      blendSrcAlpha: gl.getParameter(gl.BLEND_SRC_ALPHA) as number,
      blendDstAlpha: gl.getParameter(gl.BLEND_DST_ALPHA) as number,
      blendEquationRGB: gl.getParameter(gl.BLEND_EQUATION_RGB) as number,
      blendEquationAlpha: gl.getParameter(gl.BLEND_EQUATION_ALPHA) as number,
      blendColor: new Float32Array(gl.getParameter(gl.BLEND_COLOR) as Float32Array),
      depthEnabled: gl.isEnabled(gl.DEPTH_TEST),
      depthFunc: gl.getParameter(gl.DEPTH_FUNC) as number,
      depthMask: gl.getParameter(gl.DEPTH_WRITEMASK) as boolean,
      clearColor: new Float32Array(gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array),
      clearDepth: gl.getParameter(gl.DEPTH_CLEAR_VALUE) as number,
      cullEnabled: gl.isEnabled(gl.CULL_FACE),
      cullFace: gl.getParameter(gl.CULL_FACE_MODE) as number,
      frontFace: gl.getParameter(gl.FRONT_FACE) as number,
      polygonOffsetFillEnabled: gl.isEnabled(gl.POLYGON_OFFSET_FILL),
      polygonOffsetFactor: gl.getParameter(gl.POLYGON_OFFSET_FACTOR) as number,
      polygonOffsetUnits: gl.getParameter(gl.POLYGON_OFFSET_UNITS) as number,
      unpackAlignment: gl.getParameter(gl.UNPACK_ALIGNMENT) as number,
      unpackFlipY: gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) as boolean,
      packAlignment: gl.getParameter(gl.PACK_ALIGNMENT) as number,
    }
  }

  private restoreState(state: GLStateSnapshot): void {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer)
    gl.viewport(state.viewport[0], state.viewport[1], state.viewport[2], state.viewport[3])
    gl.useProgram(state.program)
    gl.bindVertexArray(state.vertexArray)
    gl.bindBuffer(gl.ARRAY_BUFFER, state.arrayBuffer)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, state.elementArrayBuffer)

    for (let index = 0; index < state.textureBindings.length; index += 1) {
      gl.activeTexture(gl.TEXTURE0 + index)
      gl.bindTexture(gl.TEXTURE_2D, state.textureBindings[index])
    }
    gl.activeTexture(state.activeTexture)

    if (state.blendEnabled) {
      gl.enable(gl.BLEND)
      gl.blendFuncSeparate(
        state.blendSrcRGB,
        state.blendDstRGB,
        state.blendSrcAlpha,
        state.blendDstAlpha,
      )
      gl.blendEquationSeparate(state.blendEquationRGB, state.blendEquationAlpha)
    } else {
      gl.disable(gl.BLEND)
    }
    gl.blendColor(
      state.blendColor[0],
      state.blendColor[1],
      state.blendColor[2],
      state.blendColor[3],
    )

    if (state.depthEnabled) gl.enable(gl.DEPTH_TEST)
    else gl.disable(gl.DEPTH_TEST)
    gl.depthFunc(state.depthFunc)
    gl.depthMask(state.depthMask)
    gl.clearColor(
      state.clearColor[0],
      state.clearColor[1],
      state.clearColor[2],
      state.clearColor[3],
    )
    gl.clearDepth(state.clearDepth)

    if (state.cullEnabled) gl.enable(gl.CULL_FACE)
    else gl.disable(gl.CULL_FACE)
    gl.cullFace(state.cullFace)
    gl.frontFace(state.frontFace)
    if (state.polygonOffsetFillEnabled) gl.enable(gl.POLYGON_OFFSET_FILL)
    else gl.disable(gl.POLYGON_OFFSET_FILL)
    gl.polygonOffset(state.polygonOffsetFactor, state.polygonOffsetUnits)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, state.unpackAlignment)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, state.unpackFlipY ? 1 : 0)
    gl.pixelStorei(gl.PACK_ALIGNMENT, state.packAlignment)
  }

  private ensureTargets(
    graph: RenderGraph,
    viewportWidth: number,
    viewportHeight: number,
    live: ReadonlySet<string>,
  ): void {
    const gl = this.gl
    const active = new Set<string>()
    for (const resource of graph.resources.values()) {
      if (resource.kind !== 'render-target') continue
      if (!live.has(resource.id)) continue
      active.add(resource.id)
      const width =
        resource.descriptor.width === 'viewport' ? viewportWidth : resource.descriptor.width
      const height =
        resource.descriptor.height === 'viewport' ? viewportHeight : resource.descriptor.height
      const fingerprint = JSON.stringify({
        width,
        height,
        format: resource.descriptor.format,
        colorSpace: resource.descriptor.colorSpace ?? resource.colors[0]?.colorSpace,
        minFilter: resource.descriptor.minFilter,
        magFilter: resource.descriptor.magFilter,
        wrapS: resource.descriptor.wrapS,
        wrapT: resource.descriptor.wrapT,
        mipmaps: resource.descriptor.mipmaps === true,
        anisotropy: resource.descriptor.anisotropy ?? 1,
        depth: resource.depth,
      })
      const existing = this.targets.get(resource.id)
      if (existing?.fingerprint === fingerprint) continue
      if (existing) this.deleteTarget(existing)
      this.targets.set(resource.id, this.createTarget(resource, width, height, fingerprint))
    }

    for (const [id, target] of this.targets) {
      if (active.has(id)) continue
      this.deleteTarget(target)
      this.targets.delete(id)
    }
    gl.bindTexture(gl.TEXTURE_2D, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  private createTarget(
    resource: RenderTargetResource,
    width: number,
    height: number,
    fingerprint: string,
  ): CachedTarget {
    const gl = this.gl
    const texture = gl.createTexture()
    const framebuffer = gl.createFramebuffer()
    if (!texture || !framebuffer) throw new Error(`无法分配效果 target: ${resource.id}`)

    const mipmaps = resource.descriptor.mipmaps === true
    const info = formatInfo(
      resource.descriptor.format,
      resource.descriptor.colorSpace ?? resource.colors[0]?.colorSpace,
    )
    gl.bindTexture(gl.TEXTURE_2D, texture)
    this.configureSamplerParameters(resource.descriptor, mipmaps)
    if (mipmaps) {
      gl.texStorage2D(
        gl.TEXTURE_2D,
        mipLevelCount(width, height),
        info.internalFormat,
        width,
        height,
      )
    } else {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        info.internalFormat,
        width,
        height,
        0,
        info.format,
        info.type,
        null,
      )
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)

    let depthRenderbuffer: WebGLRenderbuffer | undefined
    let depthTexture: WebGLTexture | undefined
    if (resource.depth) {
      const depthInfo = depthFormatInfo(resource.depth.format)
      if (resource.depth.sampled) {
        depthTexture = gl.createTexture() ?? undefined
        if (!depthTexture) throw new Error(`无法分配效果深度纹理: ${resource.id}`)
        gl.bindTexture(gl.TEXTURE_2D, depthTexture)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          depthInfo.internalFormat,
          width,
          height,
          0,
          depthInfo.format,
          depthInfo.type,
          null,
        )
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTexture, 0)
      } else {
        depthRenderbuffer = gl.createRenderbuffer() ?? undefined
        if (!depthRenderbuffer) throw new Error(`无法分配效果深度附件: ${resource.id}`)
        gl.bindRenderbuffer(gl.RENDERBUFFER, depthRenderbuffer)
        gl.renderbufferStorage(gl.RENDERBUFFER, depthInfo.internalFormat, width, height)
        gl.framebufferRenderbuffer(
          gl.FRAMEBUFFER,
          gl.DEPTH_ATTACHMENT,
          gl.RENDERBUFFER,
          depthRenderbuffer,
        )
      }
    }

    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(framebuffer)
      gl.deleteTexture(texture)
      if (depthRenderbuffer) gl.deleteRenderbuffer(depthRenderbuffer)
      if (depthTexture) gl.deleteTexture(depthTexture)
      throw new Error(`效果 target framebuffer 不完整: ${resource.id}`)
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return {
      texture,
      framebuffer,
      depthRenderbuffer,
      depthTexture,
      width,
      height,
      fingerprint,
      mipmaps,
      ...(resource.depth?.clear !== undefined ? { depthClear: resource.depth.clear } : {}),
    }
  }

  private deleteTarget(target: CachedTarget): void {
    this.gl.deleteFramebuffer(target.framebuffer)
    this.gl.deleteTexture(target.texture)
    if (target.depthRenderbuffer) this.gl.deleteRenderbuffer(target.depthRenderbuffer)
    if (target.depthTexture) this.gl.deleteTexture(target.depthTexture)
  }

  private configureSamplerParameters(
    descriptor: {
      minFilter?: 'nearest' | 'linear'
      magFilter?: 'nearest' | 'linear'
      wrapS?: 'clamp-to-edge' | 'repeat' | 'mirrored-repeat'
      wrapT?: 'clamp-to-edge' | 'repeat' | 'mirrored-repeat'
      anisotropy?: number
    },
    mipmaps: boolean,
    depth = false,
  ): void {
    const gl = this.gl
    const minFilter = depth
      ? gl.NEAREST
      : mipmaps
        ? descriptor.minFilter === 'nearest'
          ? gl.NEAREST_MIPMAP_NEAREST
          : gl.LINEAR_MIPMAP_LINEAR
        : descriptor.minFilter === 'nearest'
          ? gl.NEAREST
          : gl.LINEAR
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter)
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MAG_FILTER,
      descriptor.magFilter === 'nearest' ? gl.NEAREST : gl.LINEAR,
    )
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, this.wrapMode(descriptor.wrapS))
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, this.wrapMode(descriptor.wrapT))
    if (!depth) this.applyAnisotropy(descriptor.anisotropy)
  }

  private applyAnisotropy(requested: number | undefined): void {
    if (requested === undefined || requested <= 1) return
    const extension = this.getAnisotropyExtension()
    if (!extension) return
    if (this.maxAnisotropy === undefined) {
      this.maxAnisotropy = this.gl.getParameter(extension.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number
    }
    this.gl.texParameterf(
      this.gl.TEXTURE_2D,
      extension.TEXTURE_MAX_ANISOTROPY_EXT,
      Math.min(requested, this.maxAnisotropy),
    )
  }

  private getAnisotropyExtension(): {
    TEXTURE_MAX_ANISOTROPY_EXT: number
    MAX_TEXTURE_MAX_ANISOTROPY_EXT: number
  } | null {
    if (this.anisotropyExtension === undefined) {
      this.anisotropyExtension = this.gl.getExtension('EXT_texture_filter_anisotropic') as {
        TEXTURE_MAX_ANISOTROPY_EXT: number
        MAX_TEXTURE_MAX_ANISOTROPY_EXT: number
      } | null
    }
    return this.anisotropyExtension
  }

  private async ensureExternalTextures(
    graph: RenderGraph,
    live: ReadonlySet<string>,
    signal?: AbortSignal,
  ): Promise<void> {
    const gl = this.gl
    const active = new Set<string>()

    for (const resource of graph.resources.values()) {
      if (resource.kind !== 'texture' && resource.kind !== 'image-texture') continue
      const descriptor = resource.descriptor
      if (!descriptor.source && descriptor.data === undefined) continue
      // 来源校验先于活跃集过滤：包内声明的非法来源必须稳定报错，哪怕这一帧没有绘制它。
      if (resource.kind === 'image-texture' && !/^blob:/i.test(descriptor.source ?? '')) {
        throw new Error(`效果图片只支持包内图片生成的 Blob URL: ${descriptor.source}`)
      }
      if (!live.has(resource.id)) continue

      active.add(resource.id)
      const width = typeof descriptor.width === 'number' ? descriptor.width : gl.drawingBufferWidth
      const height =
        typeof descriptor.height === 'number' ? descriptor.height : gl.drawingBufferHeight
      if (width > this.maxTextureSize || height > this.maxTextureSize) {
        // LUT 等按尺寸打包的纹理很容易超过 GPU 上限：不拦的话 texImage2D 只报 GL 错误，
        // 采样到全黑且没有任何可读提示。
        throw new Error(
          `效果纹理 ${resource.id} 尺寸 ${width}×${height} 超过 GPU 上限 ${this.maxTextureSize}`,
        )
      }
      const fingerprint = JSON.stringify({
        source: descriptor.source,
        data: descriptor.data,
        width,
        height,
        format: descriptor.format,
        colorSpace: descriptor.colorSpace,
        minFilter: descriptor.minFilter,
        magFilter: descriptor.magFilter,
        wrapS: descriptor.wrapS,
        wrapT: descriptor.wrapT,
        mipmaps: descriptor.mipmaps === true,
        anisotropy: descriptor.anisotropy ?? 1,
      })
      const existing = this.externalTextures.get(resource.id)
      if (existing?.fingerprint === fingerprint) continue
      if (existing) {
        gl.deleteTexture(existing.texture)
        this.externalTextures.delete(resource.id)
      }

      const texture = gl.createTexture()
      if (!texture) throw new Error(`无法分配效果纹理: ${resource.id}`)

      try {
        const info = formatInfo(descriptor.format, descriptor.colorSpace)
        gl.bindTexture(gl.TEXTURE_2D, texture)
        this.configureSamplerParameters(descriptor, descriptor.mipmaps === true)

        if (resource.kind === 'image-texture') {
          const response = await fetch(descriptor.source!, { signal })
          if (!response.ok)
            throw new Error(`加载效果图片失败: ${descriptor.source} (${response.status})`)
          // ImageBitmap ignores UNPACK_FLIP_Y_WEBGL / UNPACK_PREMULTIPLY_ALPHA_WEBGL;
          // bake both the main-screen orientation and source RGBA into the bitmap.
          const blob = await response.blob()
          signal?.throwIfAborted()
          const image = await abortable(
            createImageBitmap(blob, {
              imageOrientation: 'flipY',
              premultiplyAlpha: 'none',
            }),
            signal,
            (late) => late.close(),
          )
          try {
            signal?.throwIfAborted()
            if (this.destroyed) throw new Error('自定义效果执行器已销毁')
            gl.bindTexture(gl.TEXTURE_2D, texture)
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              info.internalFormat,
              info.format,
              info.uploadType,
              image,
            )
          } finally {
            image.close()
          }
        } else if (descriptor.data !== undefined) {
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            info.internalFormat,
            width,
            height,
            0,
            info.format,
            info.uploadType,
            this.createTextureData(descriptor.data, descriptor.format),
          )
        } else {
          throw new Error(`效果纹理 ${resource.id} 需要 data 或 source`)
        }

        if (descriptor.mipmaps) gl.generateMipmap(gl.TEXTURE_2D)

        this.externalTextures.set(resource.id, { texture, fingerprint })
      } catch (error) {
        gl.deleteTexture(texture)
        throw error
      }
    }

    for (const [id, entry] of this.externalTextures) {
      if (active.has(id)) continue
      gl.deleteTexture(entry.texture)
      this.externalTextures.delete(id)
    }
    gl.bindTexture(gl.TEXTURE_2D, null)
  }

  private createTextureData(
    data: number[] | Uint8Array | Float32Array,
    format: ColorFormat,
  ): ArrayBufferView {
    if (format === 'rgba8' || format === 'r8') {
      return data instanceof Uint8Array ? data : new Uint8Array(data)
    }
    return data instanceof Float32Array ? data : new Float32Array(data)
  }

  private wrapMode(mode: 'clamp-to-edge' | 'repeat' | 'mirrored-repeat' | undefined): number {
    if (mode === 'repeat') return this.gl.REPEAT
    if (mode === 'mirrored-repeat') return this.gl.MIRRORED_REPEAT
    return this.gl.CLAMP_TO_EDGE
  }

  private ensureBuffers(graph: RenderGraph, live: ReadonlySet<string>): void {
    const gl = this.gl
    for (const resource of graph.resources.values()) {
      if (resource.kind !== 'buffer') continue
      if (!live.has(resource.id)) continue
      const descriptor = resource.descriptor
      const fingerprint = `${resource.bufferKind}:${descriptor.type}:${descriptor.data.join(',')}`
      const existing = this.buffers.get(resource.id)
      if (existing?.fingerprint === fingerprint) continue

      const target = resource.bufferKind === 'index' ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER
      const data = this.createBufferArray(resource)
      let buffer = existing?.buffer
      if (
        !buffer ||
        !existing ||
        existing.capacity !== descriptor.capacity ||
        existing.type !== descriptor.type
      ) {
        if (buffer) gl.deleteBuffer(buffer)
        buffer = gl.createBuffer() ?? undefined
        if (!buffer) throw new Error(`无法分配效果 buffer: ${resource.id}`)
      }
      gl.bindBuffer(target, buffer)
      gl.bufferData(target, data, descriptor.usage === 'dynamic' ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW)
      descriptor.dirtyRanges = []
      this.buffers.set(resource.id, {
        buffer,
        fingerprint,
        capacity: descriptor.capacity,
        type: descriptor.type,
      })
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null)

    // 回收不再被本帧引用的 buffer；VAO 已由 pruneUnusedMeshes 按 mesh 存活回收。
    for (const [id, cached] of this.buffers) {
      if (live.has(id)) continue
      gl.deleteBuffer(cached.buffer)
      this.buffers.delete(id)
    }
  }

  /** 释放不再被本帧任何 mesh 命令引用的 VAO。 */
  private pruneUnusedMeshes(live: ReadonlySet<string>): void {
    for (const [key, cached] of this.meshes) {
      if (live.has(cached.meshId)) continue
      this.gl.deleteVertexArray(cached.vao)
      this.meshes.delete(key)
    }
  }

  /** 保留图中声明的 Program，供后续帧启用的 draw cell 复用。 */
  private pruneUnusedPrograms(graph: RenderGraph): void {
    for (const [id, cached] of this.programs) {
      if (graph.materials.has(id)) continue
      this.gl.deleteProgram(cached.program)
      this.programs.delete(id)
    }
  }

  private createBufferArray(
    resource: BufferResource,
  ): Float32Array | Uint8Array | Uint16Array | Uint32Array {
    const values = resource.descriptor.data
    switch (resource.descriptor.type) {
      case 'float32':
        return new Float32Array(values)
      case 'uint8':
        return new Uint8Array(values)
      case 'uint32':
        return new Uint32Array(values)
      case 'uint16':
        return new Uint16Array(values)
    }
  }

  private executeMesh(
    command: DrawMeshCommand,
    graph: RenderGraph,
    options: ExecuteGraphOptions,
  ): void {
    const gl = this.gl
    const instanceCount = command.instanceCount ?? 1
    if (instanceCount === 0) return

    const mesh = graph.resources.get(command.mesh)
    if (!mesh || mesh.kind !== 'mesh') throw new Error(`缺少效果 Mesh: ${command.mesh}`)

    this.configureBlend(command.blend)
    const program = this.getProgram(command.program, graph.materials)
    const vao = this.getMeshVao(command.program, mesh, graph, program)

    gl.useProgram(program)
    gl.bindVertexArray(vao)
    this.applyUniforms(program, command.uniforms, graph, options)

    const mode = mesh.topology === 'triangle-strip' ? gl.TRIANGLE_STRIP : gl.TRIANGLES
    if (mesh.indexBuffer) {
      const index = graph.resources.get(mesh.indexBuffer)
      if (!index || index.kind !== 'buffer')
        throw new Error(`缺少效果 index buffer: ${mesh.indexBuffer}`)
      const indexType = index.descriptor.type === 'uint32' ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT
      if (instanceCount > 1) {
        gl.drawElementsInstanced(mode, mesh.indexCount ?? 0, indexType, 0, instanceCount)
      } else {
        gl.drawElements(mode, mesh.indexCount ?? 0, indexType, 0)
      }
    } else if (instanceCount > 1) {
      gl.drawArraysInstanced(mode, 0, mesh.vertexCount, instanceCount)
    } else {
      gl.drawArrays(mode, 0, mesh.vertexCount)
    }
  }

  private getProgram(
    id: MaterialId,
    materials: ReadonlyMap<MaterialId, MaterialDefinition>,
  ): WebGLProgram {
    const definition = materials.get(id)
    if (!definition) throw new Error(`缺少效果 Program: ${id}`)
    const existing = this.programs.get(id)
    if (
      existing &&
      existing.vertex === definition.vertex &&
      existing.fragment === definition.fragment
    ) {
      return existing.program
    }
    if (existing) {
      this.gl.deleteProgram(existing.program)
      for (const mesh of this.meshes.values()) this.gl.deleteVertexArray(mesh.vao)
      this.meshes.clear()
    }
    const program = this.createProgram(definition)
    this.programs.set(id, {
      program,
      vertex: definition.vertex,
      fragment: definition.fragment,
    })
    return program
  }

  private createProgram(definition: MaterialDefinition): WebGLProgram {
    const gl = this.gl
    const shaders: WebGLShader[] = []
    try {
      shaders.push(this.compileShader(gl.VERTEX_SHADER, definition.vertex, definition.vertexPath))
      shaders.push(
        this.compileShader(gl.FRAGMENT_SHADER, definition.fragment, definition.fragmentPath),
      )
      const program = gl.createProgram()
      if (!program) throw new Error('无法创建效果 Program')
      for (const shader of shaders) gl.attachShader(program, shader)
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(program) ?? 'unknown link error'
        gl.deleteProgram(program)
        const files = [definition.vertexPath, definition.fragmentPath].filter(Boolean).join(' / ')
        throw new Error(`效果 Program 链接失败${files ? ` (${files})` : ''}: ${log}`)
      }
      for (const shader of shaders) gl.detachShader(program, shader)
      return program
    } finally {
      for (const shader of shaders) gl.deleteShader(shader)
    }
  }

  private compileShader(type: number, source: string, path?: string): WebGLShader {
    const gl = this.gl
    const shader = gl.createShader(type)
    if (!shader) throw new Error('无法创建效果 Shader')
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? 'unknown compile error'
      gl.deleteShader(shader)
      throw new Error(`效果 Shader 编译失败${path ? ` (${path})` : ''}: ${log}`)
    }
    return shader
  }

  private getMeshVao(
    programId: string,
    mesh: MeshResource,
    graph: RenderGraph,
    program: WebGLProgram,
  ): WebGLVertexArrayObject {
    const key = `${programId}:${mesh.id}`
    const existing = this.meshes.get(key)
    if (existing) return existing.vao

    const gl = this.gl
    const vao = gl.createVertexArray()
    if (!vao) throw new Error('无法创建效果 VAO')
    gl.bindVertexArray(vao)
    const material = graph.materials.get(programId)
    if (!material) throw new Error(`缺少效果 Program 定义: ${programId}`)

    for (const [semantic, bufferId] of Object.entries(mesh.vertexBuffers)) {
      const bufferResource = graph.resources.get(bufferId)
      if (!bufferResource || bufferResource.kind !== 'buffer') {
        throw new Error(`缺少效果顶点 buffer: ${bufferId}`)
      }
      const buffer = this.buffers.get(bufferId)
      if (!buffer) throw new Error(`效果顶点 buffer 尚未上传: ${bufferId}`)
      const inputName = material.vertexInputs?.[semantic] ?? this.defaultVertexInput(semantic)
      if (!inputName) throw new Error(`Program ${programId} 没有 ${semantic} 的顶点输入映射`)
      const location = gl.getAttribLocation(program, inputName)
      if (location < 0) throw new Error(`Program ${programId} 没有声明顶点输入 ${inputName}`)
      const layout =
        mesh.attributes?.[semantic] ??
        this.defaultAttributeLayout(semantic, bufferResource.descriptor.type)
      if (!layout) throw new Error(`Mesh ${mesh.id} 缺少 ${semantic} 顶点布局`)

      gl.bindBuffer(gl.ARRAY_BUFFER, buffer.buffer)
      gl.enableVertexAttribArray(location)
      gl.vertexAttribPointer(
        location,
        layout.components,
        this.attributeType(layout.type ?? bufferResource.descriptor.type),
        layout.normalized ?? false,
        layout.stride ?? 0,
        layout.offset ?? 0,
      )
      gl.vertexAttribDivisor(location, layout.divisor ?? 0)
    }

    if (mesh.indexBuffer) {
      const index = this.buffers.get(mesh.indexBuffer)
      if (!index) throw new Error(`效果 index buffer 尚未上传: ${mesh.indexBuffer}`)
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index.buffer)
    }

    gl.bindVertexArray(null)
    this.meshes.set(key, { vao, meshId: mesh.id })
    return vao
  }

  private defaultVertexInput(semantic: string): string | undefined {
    return {
      position: 'a_position',
      normal: 'a_normal',
      uv0: 'a_uv0',
      color0: 'a_color0',
    }[semantic]
  }

  private defaultAttributeLayout(
    semantic: string,
    type: BufferDataType,
  ): VertexAttributeLayout | undefined {
    const components: Record<string, 1 | 2 | 3 | 4> = {
      position: 3,
      normal: 3,
      uv0: 2,
      color0: 4,
    }
    const size = components[semantic]
    return size ? { components: size, type } : undefined
  }

  private attributeType(type: BufferDataType): number {
    if (type === 'float32') return this.gl.FLOAT
    if (type === 'uint8') return this.gl.UNSIGNED_BYTE
    if (type === 'uint16') return this.gl.UNSIGNED_SHORT
    return this.gl.UNSIGNED_INT
  }

  private applyUniforms(
    program: WebGLProgram,
    uniforms: UniformBindings | undefined,
    graph: RenderGraph,
    options: ExecuteGraphOptions,
  ): void {
    if (!uniforms) return
    const gl = this.gl
    let textureUnit = 0

    for (const [name, binding] of Object.entries(uniforms)) {
      const location = gl.getUniformLocation(program, name)
      if (!location) continue
      const value = binding.value

      if (binding.type === 'sampler2D') {
        const reference = typeof value === 'string' ? { name: value, offset: 0 } : value
        if (!isTextureReference(reference)) {
          throw new Error(`Sampler uniform ${name} 需要纹理资源`)
        }
        const texture = this.resolveTexture(reference, graph, options)
        if (!texture) {
          throw new Error(
            `Sampler uniform ${name} 找不到纹理: ${reference.name}${reference.depth ? ' (depth)' : ''}`,
          )
        }
        if (textureUnit >= TEXTURE_STATE_UNITS) {
          throw new Error('自定义效果首版最多支持 8 个并行采样纹理')
        }
        gl.activeTexture(gl.TEXTURE0 + textureUnit)
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.uniform1i(location, textureUnit)
        textureUnit += 1
        continue
      }

      if (
        typeof value === 'string' ||
        (value && !Array.isArray(value) && typeof value === 'object')
      ) {
        throw new Error(`Uniform ${name} 不能使用资源 ID`)
      }
      const values = Array.isArray(value) ? value : [value]
      switch (binding.type) {
        case 'float':
          gl.uniform1f(location, values[0] ?? 0)
          break
        case 'vec2':
          gl.uniform2fv(location, values)
          break
        case 'vec3':
          gl.uniform3fv(location, values)
          break
        case 'vec4':
          gl.uniform4fv(location, values)
          break
        case 'int':
          gl.uniform1i(location, values[0] ?? 0)
          break
        case 'ivec2':
          gl.uniform2iv(location, values)
          break
        case 'ivec3':
          gl.uniform3iv(location, values)
          break
        case 'ivec4':
          gl.uniform4iv(location, values)
          break
        case 'mat4':
          gl.uniformMatrix4fv(location, false, values)
          break
        default:
          throw new Error(`不支持的 uniform 类型: ${binding.type}`)
      }
    }
  }

  private resolveTexture(
    reference: SamplerTextureReference,
    graph: RenderGraph,
    options: ExecuteGraphOptions,
  ): WebGLTexture | undefined {
    if (reference.depth) {
      return this.targets.get(reference.name)?.depthTexture
    }
    const host = options.hostTextures.get(reference.name)
    if (host) return host.texture
    const external = this.externalTextures.get(reference.name)
    if (external) return external.texture
    return (
      this.targets.get(reference.name)?.texture ??
      this.texturesForTargetResource(reference.name, graph)
    )
  }

  private texturesForTargetResource(id: string, graph: RenderGraph): WebGLTexture | undefined {
    const resource = graph.resources.get(id)
    if (resource?.kind !== 'render-target') return undefined
    return this.targets.get(id)?.texture
  }

  private configureBlend(blend?: BlendState): void {
    const gl = this.gl
    if (!blend || blend.enabled === false) {
      gl.disable(gl.BLEND)
      return
    }
    gl.enable(gl.BLEND)
    gl.blendColor(...(blend.color ?? [0, 0, 0, 0]))
    gl.blendFuncSeparate(
      this.blendFactor(blend.srcRGB ?? 'src-alpha'),
      this.blendFactor(blend.dstRGB ?? 'one-minus-src-alpha'),
      this.blendFactor(blend.srcAlpha ?? 'one'),
      this.blendFactor(blend.dstAlpha ?? 'one-minus-src-alpha'),
    )
    gl.blendEquationSeparate(
      this.blendEquation(blend.equationRGB ?? 'add'),
      this.blendEquation(blend.equationAlpha ?? 'add'),
    )
  }

  private blendFactor(factor: BlendFactor): number {
    const gl = this.gl
    const factors: Record<BlendFactor, number> = {
      zero: gl.ZERO,
      one: gl.ONE,
      'src-color': gl.SRC_COLOR,
      'one-minus-src-color': gl.ONE_MINUS_SRC_COLOR,
      'dst-color': gl.DST_COLOR,
      'one-minus-dst-color': gl.ONE_MINUS_DST_COLOR,
      'src-alpha': gl.SRC_ALPHA,
      'one-minus-src-alpha': gl.ONE_MINUS_SRC_ALPHA,
      'dst-alpha': gl.DST_ALPHA,
      'one-minus-dst-alpha': gl.ONE_MINUS_DST_ALPHA,
      'constant-color': gl.CONSTANT_COLOR,
      'one-minus-constant-color': gl.ONE_MINUS_CONSTANT_COLOR,
      'constant-alpha': gl.CONSTANT_ALPHA,
      'one-minus-constant-alpha': gl.ONE_MINUS_CONSTANT_ALPHA,
      'src-alpha-saturate': gl.SRC_ALPHA_SATURATE,
    }
    return factors[factor]
  }

  private blendEquation(equation: BlendEquation): number {
    const gl = this.gl
    if (equation === 'subtract') return gl.FUNC_SUBTRACT
    if (equation === 'reverse-subtract') return gl.FUNC_REVERSE_SUBTRACT
    if (equation === 'min') return gl.MIN
    if (equation === 'max') return gl.MAX
    return gl.FUNC_ADD
  }

  private configureDepth(pass: RenderPass, target?: CachedTarget): void {
    const gl = this.gl
    const depth = pass.depthState
    if (!depth?.enabled) {
      gl.disable(gl.DEPTH_TEST)
      gl.depthMask(true)
      return
    }
    if (!target?.depthRenderbuffer && !target?.depthTexture) {
      throw new Error(`Pass ${pass.id} 没有深度附件`)
    }
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(this.depthFunction(depth.func))
    gl.depthMask(depth.write ?? true)
    gl.clearDepth(depth.clear ?? target.depthClear ?? 1)
    gl.clear(gl.DEPTH_BUFFER_BIT)
  }

  private depthFunction(func: DepthFunc | undefined): number {
    const gl = this.gl
    if (func === 'never') return gl.NEVER
    if (func === 'equal') return gl.EQUAL
    if (func === 'lequal') return gl.LEQUAL
    if (func === 'greater') return gl.GREATER
    if (func === 'notequal') return gl.NOTEQUAL
    if (func === 'gequal') return gl.GEQUAL
    if (func === 'always') return gl.ALWAYS
    return gl.LESS
  }

  private configureRaster(pass: RenderPass): void {
    const gl = this.gl
    const raster = pass.raster
    if (!raster || raster.cull === 'none' || raster.cull === undefined) {
      gl.disable(gl.CULL_FACE)
    } else {
      gl.enable(gl.CULL_FACE)
      gl.cullFace(raster.cull === 'front' ? gl.FRONT : gl.BACK)
    }
    gl.frontFace(raster?.frontFace === 'cw' ? gl.CW : gl.CCW)
    if (raster?.polygonOffset) {
      gl.enable(gl.POLYGON_OFFSET_FILL)
      gl.polygonOffset(raster.polygonOffset.factor, raster.polygonOffset.units)
    } else {
      gl.disable(gl.POLYGON_OFFSET_FILL)
    }
  }

  private clearAttachments(pass: RenderPass, target?: CachedTarget): void {
    if (!target) return
    const gl = this.gl
    for (const [index, color] of pass.colors.entries()) {
      const configured = pass.clearColors?.[color.attachment] ?? color.clear
      if (configured) gl.clearBufferfv(gl.COLOR, index, configured)
    }
    const depthClear = pass.clearDepth ?? pass.depthState?.clear ?? target.depthClear
    if (depthClear !== undefined) gl.clearBufferfv(gl.DEPTH, 0, [depthClear])
  }
}

export function getRenderResourceTexture(
  resource: RenderResource | undefined,
  graph: RenderGraph,
  executor: WebGLExecutor,
): WebGLTexture | undefined {
  if (!resource) return undefined
  if (resource.kind === 'render-target') {
    return (executor as unknown as { targets: Map<string, CachedTarget> }).targets.get(resource.id)
      ?.texture
  }
  return undefined
}

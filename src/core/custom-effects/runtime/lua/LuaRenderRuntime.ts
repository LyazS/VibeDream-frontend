import luaWasmUrl from 'wasmoon/dist/glue.wasm?url'
import { LuaFactory, LuaLibraries, type LuaEngine } from 'wasmoon'
import {
  RenderGraphBuilder,
  RenderPassBuilder,
  normalizeVertexAttributeLayout,
} from '../render-graph/graph'
import type {
  BlendEquation,
  BlendFactor,
  BlendState,
  BufferDataType,
  CustomEffectFrameContext,
  DrawMeshCommand,
  RenderGraph,
  ResourceId,
  TextureDescriptor,
  UniformBindings,
  UniformType,
  VertexAttributeLayout,
} from '../render-graph/types'

const OUTPUT_TARGET_ID = '__custom_effect_output__'
const BLEND_FACTORS: BlendFactor[] = [
  'zero',
  'one',
  'src-color',
  'one-minus-src-color',
  'dst-color',
  'one-minus-dst-color',
  'src-alpha',
  'one-minus-src-alpha',
  'dst-alpha',
  'one-minus-dst-alpha',
  'constant-color',
  'one-minus-constant-color',
  'constant-alpha',
  'one-minus-constant-alpha',
  'src-alpha-saturate',
]
const BLEND_EQUATIONS: BlendEquation[] = ['add', 'subtract', 'reverse-subtract', 'min', 'max']
const UNIFORM_TYPES: UniformType[] = [
  'float',
  'vec2',
  'vec3',
  'vec4',
  'int',
  'ivec2',
  'ivec3',
  'ivec4',
  'mat4',
  'sampler2D',
]

const IMAGE_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
}

function getImageMimeType(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase() ?? ''
  return IMAGE_MIME_TYPES[extension] ?? 'application/octet-stream'
}

interface HandledResource {
  id: ResourceId
}

type LuaState = Record<string, unknown>

export interface CustomEffectFrameOptions {
  progress: number
  width: number
  height: number
  frame: number
  fps: number
  params: Record<string, unknown>
}

/** 编译期文件清单；声明后未列入清单的路径会得到明确错误。 */
export interface CustomEffectRuntimeCompileOptions {
  declaredFiles?: readonly string[]
  /** 入口文件相对路径，用于 Lua 报错和诊断定位。 */
  entryPath?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeNumericArray(value: unknown, label: string): number[] {
  if (Array.isArray(value)) return value.map((item) => Number(item))
  if (isRecord(value)) {
    const entries = Object.entries(value)
      .filter(([key]) => /^\d+$/.test(key))
      .sort(([left], [right]) => Number(left) - Number(right))
    if (entries.length > 0) return entries.map(([, item]) => Number(item))
  }
  throw new Error(`${label} 必须是数字数组`)
}

/**
 * 首版 Lua Render Graph 运行时。
 *
 * 在 wasmoon 沙箱中执行 setup/render，把 Lua 声明的资源写入 RenderGraphBuilder。
 * 只开放渲染所需库，不注入 DOM、网络或文件系统能力。
 */
export class LuaRenderRuntime {
  private readonly factory: LuaFactory
  private engine?: LuaEngine
  private builder?: RenderGraphBuilder
  private state: LuaState = {}
  private files: Record<string, string | Uint8Array> = {}
  private declaredFiles?: Set<string>
  private resourceCounter = 0
  private outputPass?: { handle: ReturnType<LuaRenderRuntime['createPassHandle']> }
  private readonly targetPasses = new Map<
    string,
    ReturnType<LuaRenderRuntime['createPassHandle']>
  >()
  private readonly imageUrls = new Map<string, string>()

  constructor(options: { wasmUrl?: string } = {}) {
    this.factory = new LuaFactory(options.wasmUrl ?? luaWasmUrl)
  }

  async compile(
    entrySource: string,
    files: Record<string, string | Uint8Array>,
    options: CustomEffectRuntimeCompileOptions = {},
  ): Promise<void> {
    this.clearImageUrls()
    this.declaredFiles = options.declaredFiles ? new Set(options.declaredFiles) : undefined
    this.files = files
    this.resourceCounter = 0
    this.outputPass = undefined
    this.targetPasses.clear()
    const builder = new RenderGraphBuilder()
    const engine = await this.factory.createEngine({
      openStandardLibs: false,
      injectObjects: false,
      functionTimeout: 2000,
    })

    try {
      for (const library of [
        LuaLibraries.Base,
        LuaLibraries.Table,
        LuaLibraries.String,
        LuaLibraries.Math,
      ]) {
        engine.global.loadLibrary(library)
      }

      engine.global.set('__render_graph_sdk', () => this.createSdk(builder))
      engine.global.set('__lua_file', (path: string) => {
        this.assertDeclared(path, 'Lua 模块')
        const content = files[path]
        return typeof content === 'string' ? content : undefined
      })
      engine.global.set('__shader_file', (path: string) => {
        this.assertDeclared(path, 'Shader 文件')
        const content = files[path]
        if (content === undefined) throw new Error(`Shader 文件不存在: ${path}`)
        if (typeof content !== 'string') throw new Error(`Shader 文件必须是文本: ${path}`)
        return content
      })

      await engine.doString(`
        local moduleCache = {}
        local loadingModules = {}

        local function modulePath(name)
          if type(name) ~= "string" or name == "" then
            error("module name must be a non-empty string", 3)
          end
          local path = name:gsub("\\\\", "/")
          if not path:find("/", 1, true) and not path:match("%.lua$") then path = path:gsub("%.", "/") end
          if path:sub(-4) ~= ".lua" then path = path .. ".lua" end
          if path:sub(1, 1) == "/" then error("module path must stay inside the effect package: " .. name, 3) end
          for segment in path:gmatch("[^/]+") do
            if segment == "." or segment == ".." then error("module path must stay inside the effect package: " .. name, 3) end
          end
          return path
        end

        function require(name)
          if name == "render_graph" then
            if moduleCache[name] == nil then moduleCache[name] = __render_graph_sdk() end
            return moduleCache[name]
          end
          local path = modulePath(name)
          if moduleCache[path] ~= nil then return moduleCache[path] end
          if loadingModules[path] then error("cyclic Lua module dependency: " .. path, 2) end
          local source = __lua_file(path)
          if source == nil then error("Lua module not found: " .. path, 2) end
          local chunk, loadError = load(source, "@" .. path, "t", _ENV)
          if not chunk then error(loadError, 2) end
          loadingModules[path] = true
          local result = chunk()
          loadingModules[path] = nil
          if result == nil then result = true end
          moduleCache[path] = result
          return result
        end
      `)
      this.builder = builder
      engine.global.set('__custom_effect_entry_source', entrySource)
      engine.global.set('__custom_effect_entry_path', options.entryPath ?? 'main.lua')
      await engine.doString(`
        local chunk, loadError = load(__custom_effect_entry_source, "@" .. __custom_effect_entry_path, "t", _ENV)
        if not chunk then error(loadError, 0) end
        return chunk()
      `)

      const setup = engine.global.get('setup')
      const render = engine.global.get('render')
      if (typeof setup !== 'function') throw new Error('效果包必须定义 setup()')
      if (typeof render !== 'function') throw new Error('效果包必须定义 render(ctx, state)')

      const state = await setup()
      this.state = state && typeof state === 'object' ? (state as LuaState) : {}
      const previousEngine = this.engine
      this.engine = engine
      previousEngine?.global.close()
    } catch (error) {
      engine.global.close()
      this.engine = undefined
      this.builder = undefined
      this.clearImageUrls()
      throw this.normalizeError(error)
    }
  }

  async buildGraph(options: CustomEffectFrameOptions): Promise<RenderGraph> {
    if (!this.engine || !this.builder) {
      throw new Error('Lua 运行时尚未编译')
    }

    const render = this.engine.global.get('render')
    if (typeof render !== 'function') throw new Error('效果包缺少 render(ctx, state)')

    const context: CustomEffectFrameContext = {
      progress: options.progress,
      width: options.width,
      height: options.height,
      time: options.frame / Math.max(1, options.fps),
      frame: options.frame,
      fps: options.fps,
      params: options.params,
    }

    try {
      await render(context, this.state)
      return this.builder.compile(OUTPUT_TARGET_ID)
    } catch (error) {
      throw this.normalizeError(error)
    }
  }

  async close(): Promise<void> {
    this.engine?.global.close()
    this.engine = undefined
    this.builder = undefined
    this.state = {}
    this.declaredFiles = undefined
    this.outputPass = undefined
    this.targetPasses.clear()
    this.clearImageUrls()
  }

  private createSdk(builder: RenderGraphBuilder) {
    const nextId = (prefix: string): ResourceId => {
      this.resourceCounter += 1
      return `__effect_${prefix}_${this.resourceCounter}`
    }

    const createPassHandle = (pass: RenderPassBuilder) => this.createPassHandle(pass)

    return {
      externalTexture: (name: string): HandledResource => {
        if (name !== 'MAIN_INPUT') {
          throw new Error('首版只允许 externalTexture("MAIN_INPUT")')
        }
        builder.externalTexture(name)
        return { id: name }
      },

      outputTarget: () => {
        builder.outputTarget(OUTPUT_TARGET_ID)
        if (!this.outputPass) {
          const pass = new RenderPassBuilder('output')
          pass.write(OUTPUT_TARGET_ID)
          builder.addPass(pass.pass)
          this.outputPass = { handle: createPassHandle(pass) }
        }
        return this.outputPass.handle
      },

      renderTarget: (name: string, descriptor: Record<string, unknown> = {}) => {
        if (!name || name === OUTPUT_TARGET_ID) throw new Error('renderTarget 需要唯一名称')
        const cached = this.targetPasses.get(name)
        if (cached) return cached
        builder.renderTarget(
          name,
          descriptor as Partial<import('../render-graph/types').RenderTargetDescriptor>,
        )
        const pass = new RenderPassBuilder(name)
        pass.write(name)
        builder.addPass(pass.pass)
        const handle = createPassHandle(pass)
        this.targetPasses.set(name, handle)
        return handle
      },

      texture: (name: string, descriptor: Record<string, unknown>) => {
        const normalized = {
          ...descriptor,
          width: (descriptor.width as number | 'viewport' | undefined) ?? 'viewport',
          height: (descriptor.height as number | 'viewport' | undefined) ?? 'viewport',
          format: (descriptor.format as TextureDescriptor['format'] | undefined) ?? 'rgba8',
        } as TextureDescriptor
        builder.texture(name, normalized)
        return this.createTextureHandle(name)
      },

      imageTexture: (name: string, descriptor: Record<string, unknown> & { source: string }) => {
        if (typeof descriptor.source !== 'string') {
          throw new Error(`imageTexture ${name} 需要 source`)
        }
        const normalized = {
          ...descriptor,
          width: (descriptor.width as number | 'viewport' | undefined) ?? 'viewport',
          height: (descriptor.height as number | 'viewport' | undefined) ?? 'viewport',
          format: (descriptor.format as TextureDescriptor['format'] | undefined) ?? 'rgba8',
          source: this.resolveTextureSource(descriptor.source),
        } as TextureDescriptor & { source: string }
        builder.imageTexture(name, normalized)
        return { id: name }
      },

      vertexBuffer: (descriptor: {
        data?: unknown
        capacity?: number
        count?: number
        type?: BufferDataType
        usage?: 'static' | 'dynamic'
      }) => this.createBufferHandle(builder, 'vertex', descriptor),

      indexBuffer: (descriptor: {
        data?: unknown
        capacity?: number
        count?: number
        type?: BufferDataType
        usage?: 'static' | 'dynamic'
      }) => this.createBufferHandle(builder, 'index', descriptor),

      mesh: (descriptor: {
        vertexBuffers: Record<string, unknown>
        indexBuffer?: unknown
        topology?: string
        vertexCount: number
        indexCount?: number
        attributes?: Record<string, unknown>
      }) => {
        const id = nextId('mesh')
        const vertexBuffers: Record<string, ResourceId> = {}
        for (const [semantic, handle] of Object.entries(descriptor.vertexBuffers ?? {})) {
          vertexBuffers[semantic] = this.handleId(handle, `mesh ${id} ${semantic} buffer`)
        }
        const attributes: Record<string, VertexAttributeLayout> = {}
        for (const [semantic, layout] of Object.entries(descriptor.attributes ?? {})) {
          attributes[semantic] = normalizeVertexAttributeLayout(layout, `mesh ${id}.${semantic}`)
        }
        builder.mesh(id, {
          vertexBuffers,
          indexBuffer: descriptor.indexBuffer
            ? this.handleId(descriptor.indexBuffer, `mesh ${id} index buffer`)
            : undefined,
          topology: descriptor.topology === 'triangle-strip' ? 'triangle-strip' : 'triangles',
          vertexCount: descriptor.vertexCount,
          indexCount: descriptor.indexCount,
          attributes,
        })
        return { id }
      },

      program: (
        name: string,
        descriptor: { vertex: string; fragment: string; vertexInputs?: Record<string, string> },
      ) => {
        if (!name) throw new Error('program 需要名称')
        builder.program(name, {
          vertex: this.readShaderFile(descriptor.vertex),
          fragment: this.readShaderFile(descriptor.fragment),
          vertexPath: descriptor.vertex,
          fragmentPath: descriptor.fragment,
          vertexInputs: descriptor.vertexInputs,
        })
        return name
      },
    }
  }

  private createPassHandle(pass: RenderPassBuilder) {
    return {
      id: pass.pass.id,
      setDepth: (state: { enabled?: boolean; func?: string; write?: boolean; clear?: number }) => {
        pass.setDepth({
          enabled: state.enabled,
          func: state.func as import('../render-graph/types').DepthFunc | undefined,
          write: state.write,
          clear: state.clear,
        })
      },
      setRaster: (state: {
        cull?: 'back' | 'front' | 'none'
        frontFace?: 'ccw' | 'cw'
        polygonOffset?: { factor: number; units: number }
      }) => pass.setRaster(state),
      addDrawCell: (
        name: string,
        options: {
          mesh: unknown
          program: string
          textures?: Record<string, unknown>
          uniforms?: unknown
          blend?: unknown
          instanceCount?: number
        },
      ) => {
        const command: Omit<DrawMeshCommand, 'type'> = {
          mesh: this.handleId(options.mesh, `draw cell ${name} mesh`),
          program: options.program,
          uniforms: this.normalizeUniforms(options.uniforms),
          blend: this.normalizeBlend(options.blend, `draw cell ${name} blend`),
          enabled: true,
          instanceCount: this.normalizeInstanceCount(options.instanceCount ?? 1),
        }
        this.applyTextures(pass, command, options.textures)
        const stored = pass.drawMesh(command)
        return this.createDrawCellHandle(pass, stored, name)
      },
      clear: (color: [number, number, number, number]) => pass.clear(color),
      clearColor: (attachment: string, color: [number, number, number, number]) =>
        pass.clearColor(attachment, color),
      clearDepth: (value: number) => pass.clearDepth(value),
      addTextCell: () => {
        throw new Error('首版自定义效果暂不支持文本绘制')
      },
      addVectorCell: () => {
        throw new Error('首版自定义效果暂不支持矢量绘制')
      },
      addGlyphRun: () => {
        throw new Error('首版自定义效果暂不支持字形绘制')
      },
    }
  }

  private createDrawCellHandle(pass: RenderPassBuilder, command: DrawMeshCommand, name: string) {
    return {
      setUniform: (uniformName: string, value: unknown) => {
        const binding = this.normalizeUniform(value, uniformName)
        command.uniforms = {
          ...(command.uniforms ?? {}),
          [uniformName]: binding,
        }
        this.registerUniformDependencies(pass, { [uniformName]: binding })
      },
      setTextures: (textures: Record<string, unknown>) =>
        this.applyTextures(pass, command, textures),
      setBlend: (blend: unknown) => {
        command.blend = this.normalizeBlend(blend, `draw cell ${name} blend`)
      },
      setEnabled: (enabled: boolean) => {
        command.enabled = enabled
      },
      setInstanceCount: (count: number) => {
        command.instanceCount = this.normalizeInstanceCount(count)
      },
      update: (value: Record<string, unknown>) => {
        if (value.textures && isRecord(value.textures)) {
          this.applyTextures(pass, command, value.textures)
        }
        if (value.uniforms !== undefined) {
          const uniforms = this.normalizeUniforms(value.uniforms)
          command.uniforms = {
            ...(command.uniforms ?? {}),
            ...uniforms,
          }
          this.registerUniformDependencies(pass, uniforms)
        }
        if (value.blend !== undefined) {
          command.blend = this.normalizeBlend(value.blend, `draw cell ${name} blend`)
        }
        if (value.instanceCount !== undefined) {
          command.instanceCount = this.normalizeInstanceCount(value.instanceCount)
        }
      },
    }
  }

  private createTextureHandle(id: string) {
    return { id }
  }

  private createBufferHandle(
    builder: RenderGraphBuilder,
    kind: 'vertex' | 'index',
    descriptor: {
      data?: unknown
      capacity?: number
      count?: number
      type?: BufferDataType
      usage?: 'static' | 'dynamic'
    },
  ) {
    const id = builder.nextResourceId(kind)
    const data =
      descriptor.data === undefined
        ? undefined
        : normalizeNumericArray(descriptor.data, `${kind} buffer`)
    const resource = { ...descriptor, data }
    if (kind === 'vertex') builder.vertexBuffer(id, resource)
    else builder.indexBuffer(id, resource)
    return {
      id,
      setData: (value: unknown) =>
        builder.setBufferData(id, normalizeNumericArray(value, `buffer ${id}`)),
      updateRange: (offset: number, value: unknown) =>
        builder.updateBuffer(id, normalizeNumericArray(value, `buffer ${id}`), offset),
      setCount: (count: number) => builder.setBufferCount(id, count),
    }
  }

  private applyTextures(
    pass: RenderPassBuilder,
    command: { uniforms?: UniformBindings },
    textures?: Record<string, unknown>,
  ): void {
    for (const [uniform, value] of Object.entries(textures ?? {})) {
      const objectValue = isRecord(value) ? value : undefined
      const textureName =
        typeof value === 'string'
          ? value
          : typeof objectValue?.id === 'string'
            ? objectValue.id
            : typeof objectValue?.name === 'string'
              ? objectValue.name
              : undefined
      if (!textureName) throw new Error(`纹理绑定 ${uniform} 需要纹理句柄`)
      command.uniforms = {
        ...(command.uniforms ?? {}),
        [uniform]: {
          type: 'sampler2D',
          value: {
            name: textureName,
            offset: Number(objectValue?.offset ?? 0),
            ...(objectValue?.depth === true ? { depth: true } : {}),
          },
        },
      }
      pass.read(textureName)
    }
  }

  private registerUniformDependencies(
    pass: RenderPassBuilder,
    uniforms: UniformBindings | undefined,
  ): void {
    for (const binding of Object.values(uniforms ?? {})) {
      if (binding.type !== 'sampler2D') continue
      const value = binding.value
      if (typeof value === 'string') {
        pass.read(value)
      } else if (isRecord(value) && typeof value.name === 'string') {
        pass.read(value.name)
      }
    }
  }

  private normalizeUniform(value: unknown, name: string): UniformBindings[string] {
    if (!isRecord(value) || typeof value.type !== 'string') {
      throw new Error(`uniform ${name} 必须是 { type, value } 表`)
    }
    if (!UNIFORM_TYPES.includes(value.type as UniformType)) {
      throw new Error(`uniform ${name} 使用不支持的类型: ${value.type}`)
    }
    const type = value.type as UniformType

    if (type === 'sampler2D') {
      if (typeof value.value === 'string') {
        return { type, value: { name: value.value, offset: 0 } }
      }
      if (isRecord(value.value)) {
        const resource =
          typeof value.value.id === 'string'
            ? value.value.id
            : typeof value.value.name === 'string'
              ? value.value.name
              : undefined
        if (resource) {
          return {
            type,
            value: {
              name: resource,
              offset: Number(value.value.offset ?? 0),
              ...(value.value.depth === true ? { depth: true } : {}),
            },
          }
        }
      }
      throw new Error(`sampler uniform ${name} 需要纹理句柄`)
    }

    if (typeof value.value === 'number') return { type, value: value.value }
    return { type, value: normalizeNumericArray(value.value, `uniform ${name}`) }
  }

  private normalizeUniforms(value: unknown): UniformBindings | undefined {
    if (value === undefined || value === null) return undefined
    if (!isRecord(value)) throw new Error('uniforms 必须是表')
    const result: UniformBindings = {}
    for (const [name, raw] of Object.entries(value)) {
      result[name] = this.normalizeUniform(raw, name)
    }
    return result
  }

  private normalizeBlend(value: unknown, label: string): BlendState | undefined {
    if (value === undefined || value === null) return undefined
    if (typeof value === 'string') {
      if (value === 'alpha') return { enabled: true }
      if (value === 'premultiplied') return { enabled: true, srcRGB: 'one' }
      if (value === 'additive') {
        return { enabled: true, srcRGB: 'one', dstRGB: 'one', srcAlpha: 'one', dstAlpha: 'one' }
      }
      throw new Error(`${label} 必须是 alpha、premultiplied、additive 或 blend 表`)
    }
    if (!isRecord(value)) throw new Error(`${label} 必须是 blend 表`)

    const factor = (key: string): BlendFactor | undefined => {
      const item = value[key]
      if (item === undefined) return undefined
      if (typeof item !== 'string' || !BLEND_FACTORS.includes(item as BlendFactor)) {
        throw new Error(`${label}.${key} 不是有效 blend factor`)
      }
      return item as BlendFactor
    }
    const equation = (key: string): BlendEquation | undefined => {
      const item = value[key]
      if (item === undefined) return undefined
      if (typeof item !== 'string' || !BLEND_EQUATIONS.includes(item as BlendEquation)) {
        throw new Error(`${label}.${key} 不是有效 blend equation`)
      }
      return item as BlendEquation
    }

    let color: [number, number, number, number] | undefined
    if (value.color !== undefined) {
      const values = normalizeNumericArray(value.color, `${label}.color`)
      if (values.length !== 4) throw new Error(`${label}.color 需要四个数字`)
      color = values as [number, number, number, number]
    }
    return {
      enabled: value.enabled === undefined ? undefined : Boolean(value.enabled),
      srcRGB: factor('srcRGB'),
      dstRGB: factor('dstRGB'),
      srcAlpha: factor('srcAlpha'),
      dstAlpha: factor('dstAlpha'),
      equationRGB: equation('equationRGB'),
      equationAlpha: equation('equationAlpha'),
      color,
    }
  }

  private normalizeInstanceCount(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error('instanceCount 必须是非负整数')
    }
    return value
  }

  private handleId(value: unknown, label: string): string {
    if (typeof value === 'string') return value
    if (isRecord(value) && typeof value.id === 'string') return value.id
    throw new Error(`${label} 必须是资源句柄`)
  }

  private readShaderFile(path: string): string {
    this.assertDeclared(path, 'Shader 文件')
    const content = this.files[path]
    if (content === undefined) throw new Error(`Shader 文件不存在: ${path}`)
    if (typeof content !== 'string') throw new Error(`Shader 文件必须是文本: ${path}`)
    return content
  }

  private assertDeclared(path: string, label: string): void {
    if (this.declaredFiles && !this.declaredFiles.has(path)) {
      throw new Error(`${label}未在 config.json files 中声明: ${path}`)
    }
  }

  private resolveTextureSource(source: string): string {
    if (/^data:/i.test(source)) {
      throw new Error(`效果图片只支持包内图片生成的 Blob URL: ${source}`)
    }

    this.assertDeclared(source, '图片资源')

    const content = this.files[source]
    if (!(content instanceof Uint8Array)) {
      throw new Error(`图片资源必须是包内二进制文件: ${source}`)
    }

    const cached = this.imageUrls.get(source)
    if (cached) return cached

    const url = URL.createObjectURL(
      new Blob([content as BlobPart], { type: getImageMimeType(source) }),
    )
    this.imageUrls.set(source, url)
    return url
  }

  private clearImageUrls(): void {
    for (const url of this.imageUrls.values()) URL.revokeObjectURL(url)
    this.imageUrls.clear()
  }

  private normalizeError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error))
  }
}

export { OUTPUT_TARGET_ID }

import luaWasmUrl from 'wasmoon/dist/glue.wasm?url'
import { decorateProxy, LuaFactory, LuaLibraries, type LuaEngine } from 'wasmoon'
import { parseCubeLutValues } from '@/core/lut-assets/cube'
import {
  RenderGraphBuilder,
  RenderPassBuilder,
  normalizeVertexAttributeLayout,
} from '../render-graph/graph'
import type {
  AffineMatrix,
  BlendEquation,
  BlendFactor,
  BlendState,
  BufferDataType,
  CustomEffectFrameContext,
  DrawMeshCommand,
  DrawTextCommand,
  DrawVectorCommand,
  FontDefinition,
  GlyphTransform,
  MaterialDefinition,
  MaterialId,
  RenderGraph,
  ResourceId,
  TextStyle,
  TextureDescriptor,
  UniformBindings,
  UniformType,
  VertexAttributeLayout,
} from '../render-graph/types'
import {
  CUSTOM_EFFECT_MAIN_INPUT,
  type CustomEffectSlotState,
  type EffectSubjectTracks,
  type CustomEffectTiming,
} from '../../types'
import { decodeSvgFont } from '../svg/font'
import { SvgDocument } from '../svg/document'
import { parsePath } from '../vector/path'
import { TextFont } from '../render-graph/text-layout'
import {
  assertAllowedAssetSource,
  isAbsoluteSource,
  isRuntimeOwnedSource,
} from '../assetSourcePolicy'

const defaultFontUrl = `${import.meta.env.BASE_URL}fonts/NotoSansSC-Regular.otf`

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
  svg: 'image/svg+xml',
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
  timing: CustomEffectTiming
  width: number
  height: number
  params: Record<string, unknown>
  /** 纹理槽位状态，透传给 Lua 的 `ctx.slots`。 */
  slots?: Record<string, CustomEffectSlotState>
  subjectTracks?: EffectSubjectTracks
}

/** 编译期文件清单；声明后未列入清单的路径会得到明确错误。 */
export interface CustomEffectRuntimeCompileOptions {
  declaredFiles?: readonly string[]
  /** 入口文件相对路径，用于 Lua 报错和诊断定位。 */
  entryPath?: string
  /** config.json 中声明为 `texture` 的参数名；这些名字会成为可读的 external texture。 */
  externalTextures?: readonly string[]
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
  /** 可读的 external texture 名：`MAIN_INPUT` 加上 config.json 声明的 `texture` 参数名。 */
  private externalTextureNames: Set<string> = new Set([CUSTOM_EFFECT_MAIN_INPUT])
  private resourceCounter = 0
  private outputPass?: { handle: ReturnType<LuaRenderRuntime['createPassHandle']> }
  private readonly targetPasses = new Map<
    string,
    ReturnType<LuaRenderRuntime['createPassHandle']>
  >()
  private readonly imageUrls = new Map<string, string>()
  private readonly declaredFonts = new Map<string, FontDefinition>()
  private readonly loadedFontData = new Map<string, Uint8Array>()
  private readonly fontFiles = new Map<string, Promise<Uint8Array>>()
  private readonly shapedFonts = new Map<Uint8Array, TextFont>()
  private readonly vectorDocuments = new Map<
    string,
    { document: SvgDocument; font?: string; fonts?: Record<string, string> }
  >()
  private creatingResources = false
  private readonly fontLoader: (source: string) => Promise<Uint8Array>

  constructor(
    options: { wasmUrl?: string; loadFont?: (source: string) => Promise<Uint8Array> } = {},
  ) {
    this.factory = new LuaFactory(options.wasmUrl ?? luaWasmUrl)
    this.fontLoader =
      options.loadFont ??
      (async (source) => {
        const response = await fetch(source)
        if (!response.ok) throw new Error(`字体加载失败 ${source}: ${response.status}`)
        return new Uint8Array(await response.arrayBuffer())
      })
  }

  async compile(
    entrySource: string,
    files: Record<string, string | Uint8Array>,
    options: CustomEffectRuntimeCompileOptions = {},
  ): Promise<void> {
    this.clearImageUrls()
    this.declaredFiles = options.declaredFiles ? new Set(options.declaredFiles) : undefined
    this.externalTextureNames = new Set([
      CUSTOM_EFFECT_MAIN_INPUT,
      ...(options.externalTextures ?? []),
    ])
    this.files = files
    this.resourceCounter = 0
    this.outputPass = undefined
    this.targetPasses.clear()
    this.vectorDocuments.clear()
    this.declaredFonts.clear()
    this.loadedFontData.clear()
    this.shapedFonts.clear()
    this.creatingResources = true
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
        -- 轨迹按值传入 Lua 表，避免修改缓存或每次调用时把整个 self 传回宿主。
        function __render_subject_tracks(ctx, state, query)
          local now = ctx.timelineFrame
          for key, target in pairs(ctx.subjectTracks) do
            function target:sampleAt(frame)
              return query(key, frame)
            end
            function target:sample(offset)
              assert(type(offset) == "number" and math.abs(offset) <= 9007199254740991 and offset % 1 == 0,
                     "subjectTrack.sample requires an integer offset")
              return query(key, now + offset)
            end
          end
          return render(ctx, state)
        end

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
      // setup() 之后封存结构：render() 只能更新句柄，不能新建资源/材质/Pass。
      builder.seal()
      this.creatingResources = false
      await this.loadDeclaredFonts()
      for (const { document, font, fonts } of this.vectorDocuments.values()) {
        if (!font) continue
        const bytes = this.loadedFontData.get(font)
        if (!bytes) throw new Error(`SVG 字体不存在: ${font}`)
        document.setFont(bytes)
        if (fonts) {
          const faces: Record<string, Uint8Array> = {}
          for (const [family, id] of Object.entries(fonts)) {
            const data = this.loadedFontData.get(id)
            if (!data) throw new Error(`SVG 字体 face 不存在: ${id}`)
            faces[family] = data
          }
          document.setFontFaces(faces)
        }
      }
      const previousEngine = this.engine
      this.engine = engine
      previousEngine?.global.close()
    } catch (error) {
      engine.global.close()
      this.engine = undefined
      this.builder = undefined
      this.creatingResources = false
      this.clearImageUrls()
      throw this.normalizeError(error)
    }
  }

  get materialDefinitions(): ReadonlyMap<MaterialId, MaterialDefinition> {
    if (!this.engine || !this.builder) throw new Error('Lua 运行时尚未编译')
    return this.builder.materialDefinitions
  }

  async buildGraph(options: CustomEffectFrameOptions): Promise<RenderGraph> {
    if (!this.engine || !this.builder) {
      throw new Error('Lua 运行时尚未编译')
    }

    let tracks = options.subjectTracks
    const render = this.engine.global.get(tracks ? '__render_subject_tracks' : 'render')
    if (typeof render !== 'function') throw new Error('效果包缺少 render(ctx, state)')

    const context: CustomEffectFrameContext = {
      ...options.timing,
      width: options.width,
      height: options.height,
      params: options.params,
      slots: options.slots ?? {},
      subjectTracks: tracks?.current ?? {},
    }

    // Lua 可把方法存入 state。渲染结束后解除对该帧索引和工程对象的引用。
    try {
      const asTable = (value: object) => decorateProxy(value, { proxy: false })
      const subjectTracks = asTable(
        Object.fromEntries(
          Object.entries(context.subjectTracks).map(([key, sample]) => [key, asTable(sample)]),
        ),
      )
      if (tracks) {
        await render(
          asTable({ ...context, subjectTracks }),
          this.state,
          (key: string, frame: number) => {
            if (!tracks) throw new Error('主体轨迹仅在当前 render 中可用')
            return asTable(tracks.sampleAt(key, frame))
          },
        )
      } else {
        await render({ ...context, subjectTracks }, this.state)
      }
      // 结构已在 setup() 之前封存，每帧只编译当前句柄状态；不需要任何过期/回收窗口。
      return this.builder.compile(OUTPUT_TARGET_ID)
    } catch (error) {
      throw this.normalizeError(error)
    } finally {
      tracks = undefined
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
    this.vectorDocuments.clear()
    this.declaredFonts.clear()
    this.loadedFontData.clear()
    this.shapedFonts.clear()
    this.fontFiles.clear()
    this.creatingResources = false
    this.clearImageUrls()
  }

  private createSdk(builder: RenderGraphBuilder) {
    const nextId = (prefix: string): ResourceId => {
      this.resourceCounter += 1
      return `__effect_${prefix}_${this.resourceCounter}`
    }

    const createPassHandle = (pass: RenderPassBuilder) => this.createPassHandle(pass, builder)

    return {
      externalTexture: (name: string): HandledResource => {
        if (!this.externalTextureNames.has(name)) {
          throw new Error(
            `externalTexture("${name}") 未声明；可用：${[...this.externalTextureNames].join('、')}`,
          )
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

      lut: (name: string, descriptor: { source?: string } = {}) => {
        if (!name) throw new Error('lut 需要名称')
        if (typeof descriptor.source !== 'string') {
          throw new Error(`lut ${name} 需要 source`)
        }
        this.assertDeclared(descriptor.source, 'LUT 文件')
        const content = this.files[descriptor.source]
        if (!(content instanceof Uint8Array)) {
          throw new Error(`LUT 文件必须是二进制: ${descriptor.source}`)
        }

        const { metadata, values } = parseCubeLutValues(content)
        if (metadata.lutType !== '3d') {
          throw new Error(`rg.lut 首版只支持 3D LUT: ${descriptor.source}`)
        }
        const size = metadata.size
        const width = size * size
        const data = new Uint8Array(width * size * 4)
        let valueIndex = 0
        const toByte = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255)
        for (let blue = 0; blue < size; blue += 1) {
          for (let green = 0; green < size; green += 1) {
            for (let red = 0; red < size; red += 1) {
              const offset = (green * width + blue * size + red) * 4
              data[offset] = toByte(values[valueIndex++]!)
              data[offset + 1] = toByte(values[valueIndex++]!)
              data[offset + 2] = toByte(values[valueIndex++]!)
              data[offset + 3] = 255
            }
          }
        }

        builder.texture(name, {
          width,
          height: size,
          format: 'rgba8',
          data,
          minFilter: 'linear',
          magFilter: 'linear',
          wrapS: 'clamp-to-edge',
          wrapT: 'clamp-to-edge',
        })
        return { ...this.createTextureHandle(name), size }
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

      font: (
        name: string,
        descriptor: {
          family?: string
          source?: string
          features?: unknown
          atlas?: { pageSize?: number; padding?: number }
        } = {},
      ): string => {
        if (!name) throw new Error('font 需要名称')
        if (this.declaredFonts.has(name)) throw new Error(`字体已存在: ${name}`)
        const definition: FontDefinition = {
          family: descriptor.family?.trim() || 'Noto Sans SC',
          ...(descriptor.source?.trim() ? { source: descriptor.source.trim() } : {}),
          ...(descriptor.features !== undefined
            ? { features: this.normalizeStringArray(descriptor.features, `font ${name} features`) }
            : {}),
          ...(descriptor.atlas ? { atlas: descriptor.atlas } : {}),
        }
        this.declaredFonts.set(name, definition)
        builder.font(name, definition)
        return name
      },

      svg: (
        name: string,
        options: {
          source?: string
          data?: string
          strict?: boolean
          font?: string
          fonts?: Record<string, string>
        } = {},
      ) => this.createVectorHandle(name, options, builder),

      path: (options: {
        d: string
        fill?: string
        stroke?: string
        strokeWidth?: number
        fillRule?: string
      }) => {
        if (typeof options.d !== 'string' || !options.d.trim()) {
          throw new Error('path 需要非空 d')
        }
        parsePath(options.d)
        const escape = (value: string): string =>
          value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
        const source = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><path id="path" d="${escape(options.d)}" fill="${escape(
          options.fill ?? 'black',
        )}" stroke="${escape(options.stroke ?? 'none')}" stroke-width="${
          options.strokeWidth ?? 1
        }" fill-rule="${escape(options.fillRule ?? 'nonzero')}"/></svg>`
        return this.createVectorHandle(nextId('path'), { data: source }, builder)
      },

      glyphRun: (
        name: string,
        options: { font: unknown; text?: string; size?: number; atlas?: 'msdf' },
      ) => this.createGlyphRunHandle(name, options, builder),
    }
  }

  private createPassHandle(pass: RenderPassBuilder, builder: RenderGraphBuilder) {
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
        this.assertCanDeclareDrawable(`draw cell ${name}`)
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
      clear: (color: [number, number, number, number]) => {
        this.assertCanDeclareDrawable('clear')
        pass.clear(color)
      },
      clearColor: (attachment: string, color: [number, number, number, number]) => {
        this.assertCanDeclareDrawable(`clearColor ${attachment}`)
        pass.clearColor(attachment, color)
      },
      clearDepth: (value: number) => {
        this.assertCanDeclareDrawable('clearDepth')
        pass.clearDepth(value)
      },
      addTextCell: (
        name: string,
        options: {
          font: string
          text?: string
          size?: number
          position?: unknown
          color?: unknown
          lineHeight?: number
          letterSpacing?: number
          maxWidth?: number
          align?: TextStyle['align']
          anchor?: TextStyle['anchor']
          blend?: DrawTextCommand['blend']
        },
      ) => {
        this.assertCanDeclareDrawable(`text cell ${name}`)
        const layoutId = builder.nextResourceId(`text_${name}`)
        const color = this.normalizeColor(options.color ?? [1, 1, 1, 1], `text ${name} color`)
        const position = this.normalizePosition(options.position ?? [0, 0], `text ${name} position`)
        const style: TextStyle = {
          size: options.size ?? 24,
          color,
          ...(options.lineHeight !== undefined ? { lineHeight: options.lineHeight } : {}),
          ...(options.letterSpacing !== undefined ? { letterSpacing: options.letterSpacing } : {}),
          ...(options.maxWidth !== undefined ? { maxWidth: options.maxWidth } : {}),
          ...(options.align !== undefined ? { align: options.align } : {}),
          ...(options.anchor !== undefined ? { anchor: options.anchor } : {}),
        }
        builder.textLayout(layoutId, {
          font: options.font,
          text: options.text ?? '',
          style,
          position,
        })
        const command = pass.drawText({
          layout: layoutId,
          blend: options.blend ?? 'premultiplied',
          enabled: true,
        })
        return this.createTextCellHandle(builder, layoutId, command, name)
      },
      addVectorCell: (
        name: string,
        options: {
          svg?: unknown
          path?: unknown
          transform?: unknown
          width?: number
          height?: number
          opacity?: number
        },
      ) => {
        this.assertCanDeclareDrawable(`vector cell ${name}`)
        const document = this.handleId(options.svg ?? options.path, `vector cell ${name}`)
        const transform = this.normalizeMatrix(options.transform, `vector cell ${name} transform`)
        const command = pass.drawVector({
          document,
          transform,
          width: options.width,
          height: options.height,
          opacity: options.opacity ?? 1,
          enabled: true,
        })
        return this.createVectorCellHandle(command, name)
      },
      addGlyphRun: (
        name: string,
        options: { font: unknown; text?: string; size?: number; atlas?: 'msdf' },
      ) => {
        this.assertCanDeclareDrawable(`glyph run ${name}`)
        const glyph = this.createGlyphRunHandle(name, options, builder)
        const command = pass.drawGlyphRun({
          run: glyph.id,
          blend: 'premultiplied',
          enabled: true,
        })
        return {
          ...glyph,
          setEnabled: (enabled: boolean) => {
            command.enabled = enabled
          },
          setBlend: (blend: DrawTextCommand['blend']) => {
            command.blend = blend
          },
        }
      },
    }
  }

  private createVectorHandle(
    name: string,
    options: {
      source?: string
      data?: string
      strict?: boolean
      font?: string
      fonts?: Record<string, string>
    },
    builder: RenderGraphBuilder,
  ) {
    if (!this.creatingResources) throw new Error('SVG 资源必须在 setup() 之前创建')
    const hasSource = typeof options.source === 'string' && options.source.length > 0
    const hasData = typeof options.data === 'string' && options.data.length > 0
    if (hasSource === hasData) throw new Error('svg 需要 source 和 data 二选一')

    const sourcePath = hasSource ? options.source! : undefined
    let source: string
    if (sourcePath) {
      this.assertDeclared(sourcePath, 'SVG 文件')
      const content = this.files[sourcePath]
      if (typeof content !== 'string') throw new Error(`SVG 文件必须是文本: ${sourcePath}`)
      source = content
    } else {
      source = options.data!
    }

    const document = new SvgDocument(source, { strict: options.strict })
    for (const image of Array.from(document.xml.querySelectorAll('image, feImage'))) {
      const href = image.getAttribute('href') ?? image.getAttribute('xlink:href')
      if (!href) continue
      if (href.startsWith('#')) {
        throw new Error(`SVG 图片不支持片段引用: ${href}`)
      }
      if (isAbsoluteSource(href)) {
        // 绝对地址只接受运行时自己生成的 blob:/data:；外部 URL 会被 VectorRenderer fetch。
        if (!isRuntimeOwnedSource(href)) {
          throw new Error(`SVG 图片只支持包内文件或运行时生成的 blob:/data: 地址: ${href}`)
        }
        continue
      }
      // 相对地址必须命中已声明的包内文件：交给 VectorRenderer 按页面 URL 解析
      // 会变成同源请求（`href="../../api/..."` 也能构造出来）。
      const path = this.resolveRelativePackagePath(sourcePath, href)
      const bytes = this.files[path]
      if (!(bytes instanceof Uint8Array)) {
        throw new Error(`SVG 图片必须声明在效果包文件清单中: ${path}`)
      }
      image.setAttribute('href', this.packageBytesDataUrl(path, bytes))
    }

    const fontFaces: Record<string, string> = { ...(options.fonts ?? {}) }
    for (const [index, face] of document.fontSources.entries()) {
      if (!face.source) continue
      const id = `__svg_font:${name}:${index}`
      const key = `${face.family}:${face.weight}:${face.style}`
      const faceSource = isAbsoluteSource(face.source)
        ? assertAllowedAssetSource(face.source, 'SVG @font-face', 'font')
        : this.resolveRelativePackagePath(sourcePath, face.source)
      const definition: FontDefinition = { family: face.family, source: faceSource }
      this.declaredFonts.set(id, definition)
      builder.font(id, definition)
      fontFaces[key] ??= id
    }

    let font = options.font
    if (document.xml.querySelector('text')) {
      font ??= Object.values(fontFaces)[0] ?? '__svg_default_font'
      if (!this.declaredFonts.has(font) && font === '__svg_default_font') {
        const definition: FontDefinition = { family: 'Noto Sans SC' }
        this.declaredFonts.set(font, definition)
        builder.font(font, definition)
      }
    }

    builder.vector(name, document)
    this.vectorDocuments.set(name, { document, font, fonts: fontFaces })
    return {
      id: name,
      setAttribute: (elementId: string, attribute: string, value: string | number) => {
        document.setAttribute(elementId, attribute, String(value))
      },
      setText: (elementId: string, value: string) => document.setText(elementId, value),
      setData: (d: string) => document.setAttribute('path', 'd', d),
      hitTest: (x: number, y: number, width: number, height: number) =>
        document.hitTest(x, y, width, height),
      getDiagnostics: () => [...document.diagnostics],
    }
  }

  private createGlyphRunHandle(
    name: string,
    options: { font: unknown; text?: string; size?: number; atlas?: 'msdf' },
    builder: RenderGraphBuilder,
  ) {
    if (!name) throw new Error('glyphRun 需要名称')
    const font = this.handleId(options.font, `glyph run ${name} font`)
    if (options.atlas !== undefined && options.atlas !== 'msdf') {
      throw new Error('glyphRun 只支持 msdf atlas')
    }
    const id = builder.nextResourceId(`glyph_${name}`)
    builder.glyphRun(id, {
      font,
      text: options.text ?? '',
      size: options.size ?? 24,
      atlas: 'msdf',
      transforms: [],
    })
    return {
      id,
      setText: (text: string) => builder.updateGlyphRun(id, { text }),
      setSize: (size: number) => builder.updateGlyphRun(id, { size }),
      setGlyph: (index: number, transform: unknown) =>
        this.updateGlyphTransform(builder, id, index, transform),
      setGlyphTransforms: (transforms: unknown) => this.setGlyphTransforms(builder, id, transforms),
      getGlyphCount: () => this.getGlyphCount(builder, id),
    }
  }

  private createTextCellHandle(
    builder: RenderGraphBuilder,
    layoutId: string,
    command: DrawTextCommand,
    name: string,
  ) {
    return {
      setText: (text: string) => builder.updateTextLayout(layoutId, { text }),
      setPosition: (position: unknown) => {
        builder.updateTextLayout(layoutId, {
          position: this.normalizePosition(position, `text ${name} position`),
        })
      },
      setColor: (color: unknown) => {
        builder.updateTextLayout(layoutId, {
          style: { color: this.normalizeColor(color, `text ${name} color`) },
        })
      },
      setStyle: (style: Partial<TextStyle>) => {
        const normalized: Partial<TextStyle> = { ...style }
        if (style.color !== undefined) {
          normalized.color = this.normalizeColor(style.color, `text ${name} color`)
        }
        builder.updateTextLayout(layoutId, { style: normalized })
      },
      setEnabled: (enabled: boolean) => {
        command.enabled = enabled
      },
    }
  }

  private createVectorCellHandle(command: DrawVectorCommand, name: string) {
    return {
      setTransform: (value: unknown) => {
        command.transform = this.normalizeMatrix(value, `vector cell ${name} transform`)
      },
      setOpacity: (value: number) => {
        if (!Number.isFinite(value) || value < 0 || value > 1) {
          throw new Error('Vector opacity 必须在 0 到 1 之间')
        }
        command.opacity = value
      },
      setEnabled: (enabled: boolean) => {
        command.enabled = enabled
      },
      setViewport: (width: number, height: number) => {
        if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) {
          throw new Error('Vector viewport 必须是正数')
        }
        command.width = width
        command.height = height
      },
    }
  }

  private updateGlyphTransform(
    builder: RenderGraphBuilder,
    id: string,
    index: number,
    value: unknown,
  ): void {
    if (!Number.isInteger(index) || index < 1) throw new Error('Glyph index 必须从 1 开始')
    const resource = builder.getGlyphRun(id)
    if (!resource) throw new Error(`未知 GlyphRun: ${id}`)
    if (index > resource.transforms.length && index > this.getGlyphCount(builder, id)) {
      throw new Error(`Glyph index 超出字形数量: ${index}`)
    }
    const transforms = [...resource.transforms]
    while (transforms.length < index) transforms.push({})
    transforms[index - 1] = this.normalizeGlyphTransform(value, `glyph ${index}`)
    builder.updateGlyphRun(id, { transforms })
  }

  private setGlyphTransforms(builder: RenderGraphBuilder, id: string, value: unknown): void {
    const transforms = this.normalizeTable(value, `glyph run ${id} transforms`)
    const count = this.getGlyphCount(builder, id)
    if (transforms.length !== count) {
      throw new Error(`Glyph transform 数组必须包含 ${count} 项`)
    }
    builder.updateGlyphRun(id, {
      transforms: transforms.map((item, index) =>
        this.normalizeGlyphTransform(item, `glyph ${index + 1}`),
      ),
    })
  }

  private getGlyphCount(builder: RenderGraphBuilder, id: string): number {
    const run = builder.getGlyphRun(id)
    if (!run) return 0
    const font = builder.getResource(run.font)
    if (!font || font.kind !== 'font' || !font.data) return Array.from(run.text).length
    let shaped = this.shapedFonts.get(font.data)
    if (!shaped) {
      shaped = new TextFont(font.data)
      this.shapedFonts.set(font.data, shaped)
    }
    return shaped.layout(run.text, { size: 1, color: [1, 1, 1, 1] }, font.features).glyphs.length
  }

  private normalizeGlyphTransform(value: unknown, label: string): GlyphTransform {
    if (!isRecord(value)) throw new Error(`${label} 必须是表`)
    const vector = (key: string, length: number): number[] | undefined => {
      const raw = value[key]
      if (raw === undefined) return undefined
      return normalizeNumericArray(raw, `${label}.${key}`).slice(0, length)
    }
    const position = vector('position', 2)
    const scale = vector('scale', 2)
    const color = vector('color', 4)
    if (position && position.length !== 2) throw new Error(`${label}.position 需要两个数字`)
    if (scale && scale.length !== 2) throw new Error(`${label}.scale 需要两个数字`)
    if (
      color &&
      (color.length !== 4 || color.some((item) => !Number.isFinite(item) || item < 0 || item > 1))
    ) {
      throw new Error(`${label}.color 需要四个 0 到 1 的数字`)
    }
    const rotation = value.rotation === undefined ? undefined : Number(value.rotation)
    const opacity = value.opacity === undefined ? undefined : Number(value.opacity)
    const reveal = value.reveal === undefined ? undefined : Number(value.reveal)
    if (rotation !== undefined && !Number.isFinite(rotation)) {
      throw new Error(`${label}.rotation 必须是有限数字`)
    }
    if (opacity !== undefined && (!Number.isFinite(opacity) || opacity < 0 || opacity > 1)) {
      throw new Error(`${label}.opacity 必须在 0 到 1 之间`)
    }
    if (reveal !== undefined && (!Number.isFinite(reveal) || reveal < 0 || reveal > 1)) {
      throw new Error(`${label}.reveal 必须在 0 到 1 之间`)
    }
    return {
      ...(position ? { position: position as [number, number] } : {}),
      ...(scale ? { scale: scale as [number, number] } : {}),
      ...(color ? { color: color as [number, number, number, number] } : {}),
      ...(rotation === undefined ? {} : { rotation }),
      ...(opacity === undefined ? {} : { opacity }),
      ...(reveal === undefined ? {} : { reveal }),
    }
  }

  private normalizeTable(value: unknown, label: string): unknown[] {
    if (Array.isArray(value)) return value
    if (isRecord(value)) {
      return Object.entries(value)
        .filter(([key]) => /^\d+$/.test(key))
        .sort(([left], [right]) => Number(left) - Number(right))
        .map(([, item]) => item)
    }
    throw new Error(`${label} 必须是数组`)
  }

  private normalizeColor(value: unknown, label: string): [number, number, number, number] {
    const color = normalizeNumericArray(value, label)
    if (
      color.length !== 4 ||
      color.some((item) => !Number.isFinite(item) || item < 0 || item > 1)
    ) {
      throw new Error(`${label} 需要四个 0 到 1 的数字`)
    }
    return color as [number, number, number, number]
  }

  private normalizePosition(value: unknown, label: string): [number, number] {
    const position = normalizeNumericArray(value, label)
    if (position.length !== 2 || position.some((item) => !Number.isFinite(item))) {
      throw new Error(`${label} 需要两个有限数字`)
    }
    return position as [number, number]
  }

  private normalizeMatrix(value: unknown, label: string): AffineMatrix {
    if (value === undefined) return [1, 0, 0, 1, 0, 0]
    const matrix = normalizeNumericArray(value, label)
    if (matrix.length !== 6 || matrix.some((item) => !Number.isFinite(item))) {
      throw new Error(`${label} 需要六个有限数字`)
    }
    return matrix as AffineMatrix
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

  /**
   * 绘制单元与清屏命令同样是结构：只能在模块加载或 `setup()` 期间声明。
   * `render()` 里每帧追加命令会让同一个缓存 Pass 重复绘制，且没有回收入口。
   */
  private assertCanDeclareDrawable(label: string): void {
    if (!this.creatingResources) {
      throw new Error(`${label} 必须在 setup() 之前声明；render() 里只能更新已有句柄`)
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

  private resolveRelativePackagePath(basePath: string | undefined, href: string): string {
    const baseDirectory = basePath?.includes('/')
      ? basePath.slice(0, basePath.lastIndexOf('/'))
      : ''
    const parts = `${baseDirectory}/${href}`.split('/')
    const normalized: string[] = []
    for (const part of parts) {
      if (part === '..') normalized.pop()
      else if (part && part !== '.') normalized.push(part)
    }
    return normalized.join('/')
  }

  private packageBytesDataUrl(path: string, bytes: Uint8Array): string {
    let binary = ''
    for (let index = 0; index < bytes.length; index += 32768) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 32768))
    }
    return `data:${getImageMimeType(path)};base64,${btoa(binary)}`
  }

  private normalizeStringArray(value: unknown, label: string): string[] {
    if (Array.isArray(value)) return value.map(String)
    if (isRecord(value)) {
      const entries = Object.entries(value)
        .filter(([key]) => /^\d+$/.test(key))
        .sort(([left], [right]) => Number(left) - Number(right))
      if (entries.length > 0) return entries.map(([, item]) => String(item))
    }
    throw new Error(`${label} 必须是字符串数组`)
  }

  private async loadDeclaredFonts(): Promise<void> {
    await Promise.all(
      [...this.declaredFonts].map(async ([id, font]) => {
        const source = font.source ?? defaultFontUrl
        let bytes = this.files[source]
        if (bytes !== undefined && !(bytes instanceof Uint8Array)) {
          throw new Error(`字体 ${id} 必须是二进制 TTF/OTF: ${source}`)
        }
        if (bytes === undefined) {
          // 字体来源同样受策略约束：包内文件、blob:/data: 和同源地址，避免效果包任意探测外部主机。
          const allowed = assertAllowedAssetSource(source, `字体 ${id}`, 'font')
          let pending = this.fontFiles.get(allowed)
          if (!pending) {
            pending = this.fontLoader(allowed)
            this.fontFiles.set(allowed, pending)
            pending.catch(() => this.fontFiles.delete(allowed))
          }
          bytes = await pending
        }
        if (id.startsWith('__svg_font:')) bytes = await decodeSvgFont(bytes)
        this.builder?.updateFontData(id, bytes)
        this.loadedFontData.set(id, bytes)
      }),
    )
  }

  private normalizeError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error))
  }
}

export { OUTPUT_TARGET_ID }

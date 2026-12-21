import type { SvgDocument } from '../svg/document'
import { MSDF_MAX_TEXT_CHARACTERS } from './msdf-atlas'

import type {
  BlendState,
  BufferDataType,
  BufferResource,
  ColorAttachmentRef,
  DepthState,
  DrawMeshCommand,
  DrawGlyphRunCommand,
  DrawTextCommand,
  DrawVectorCommand,
  FontDefinition,
  FontResource,
  GlyphRunResource,
  GlyphTransform,
  TextStyle,
  TextLayoutResource,
  VectorResource,
  MaterialDefinition,
  MaterialId,
  MeshResource,
  PrimitiveTopology,
  RasterState,
  RenderGraph,
  RenderPass,
  RenderResource,
  RenderTargetDescriptor,
  RenderTargetResource,
  ResourceId,
  SamplerTextureReference,
  TextureDescriptor,
  TextureResource,
  UniformBindings,
  VertexAttributeLayout,
} from './types'
import { resolveMsdfAtlasLayout } from './msdf-atlas'

const COLOR_FORMATS = new Set(['rgba8', 'r8', 'rgba16f', 'rgba32f', 'r16f'])
const BLEND_FACTORS = new Set([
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
])
const BLEND_EQUATIONS = new Set(['add', 'subtract', 'reverse-subtract', 'min', 'max'])
const DEPTH_FUNCS = new Set([
  'never',
  'less',
  'equal',
  'lequal',
  'greater',
  'notequal',
  'gequal',
  'always',
])

const UNIFORM_LENGTHS: Record<string, number> = {
  float: 1,
  vec2: 2,
  vec3: 3,
  vec4: 4,
  int: 1,
  ivec2: 2,
  ivec3: 3,
  ivec4: 4,
  mat4: 16,
}

/** 一帧里真正会被执行器用到的资源：Pass 附件 + 命令引用 + 这些资源的传递依赖。 */
export function collectLiveResources(
  graph: Pick<RenderGraph, 'resources' | 'passes'>,
): Set<ResourceId> {
  const live = new Set<ResourceId>()
  const add = (id: ResourceId | undefined): void => {
    if (id !== undefined) live.add(id)
  }

  for (const pass of graph.passes) {
    pass.reads.forEach(add)
    pass.writes.forEach(add)
    for (const color of pass.colors) add(color.resource)

    for (const command of pass.commands) {
      if (command.type === 'mesh') {
        add(command.mesh)
        const mesh = graph.resources.get(command.mesh)
        if (mesh?.kind === 'mesh') {
          for (const buffer of Object.values(mesh.vertexBuffers)) add(buffer)
          add(mesh.indexBuffer)
        }
      } else if (command.type === 'text') {
        add(command.layout)
        const layout = graph.resources.get(command.layout)
        if (layout?.kind === 'text-layout') add(layout.font)
      } else if (command.type === 'glyph-run') {
        add(command.run)
        const run = graph.resources.get(command.run)
        if (run?.kind === 'glyph-run') add(run.font)
      } else if (command.type === 'vector') {
        add(command.document)
      }
    }
  }

  return live
}

function attachmentKey(resource: ResourceId, attachment: string): string {
  return `${resource}:${attachment}`
}

function isSamplerReference(value: unknown): value is SamplerTextureReference {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as { name?: unknown }).name === 'string' &&
    typeof (value as { offset?: unknown }).offset === 'number' &&
    ((value as { depth?: unknown }).depth === undefined ||
      typeof (value as { depth?: unknown }).depth === 'boolean')
  )
}

function normalizeDimension(value: number | 'viewport', label: string): number | 'viewport' {
  if (value === 'viewport') return value
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} 必须是正整数或 viewport`)
  }
  return value
}

function validateTextureDescriptor(id: string, descriptor: TextureDescriptor): void {
  normalizeDimension(descriptor.width, `Texture ${id} width`)
  normalizeDimension(descriptor.height, `Texture ${id} height`)
  if (!COLOR_FORMATS.has(descriptor.format)) {
    throw new Error(`Texture ${id} 使用不支持的格式: ${String(descriptor.format)}`)
  }
  if (
    descriptor.colorSpace &&
    descriptor.colorSpace !== 'linear' &&
    descriptor.colorSpace !== 'srgb'
  ) {
    throw new Error(`Texture ${id} colorSpace 必须是 linear 或 srgb`)
  }
  if (descriptor.colorSpace === 'srgb' && descriptor.format !== 'rgba8') {
    throw new Error(`Texture ${id} 的 srgb colorSpace 仅支持 rgba8 格式`)
  }
  if (descriptor.mipmaps !== undefined && typeof descriptor.mipmaps !== 'boolean') {
    throw new Error(`Texture ${id} mipmaps 必须是布尔值`)
  }
  if (
    descriptor.anisotropy !== undefined &&
    (!Number.isFinite(descriptor.anisotropy) || descriptor.anisotropy < 1)
  ) {
    throw new Error(`Texture ${id} anisotropy 必须是不小于 1 的有限数字`)
  }
}

function validateTextStyle(id: string, style: TextStyle): void {
  if (!Number.isFinite(style.size) || style.size <= 0) {
    throw new Error(`Text ${id} size 必须是正数`)
  }
  if (
    style.color.length !== 4 ||
    style.color.some((value) => !Number.isFinite(value) || value < 0 || value > 1)
  ) {
    throw new Error(`Text ${id} color 需要四个 0 到 1 的数字`)
  }
  if (
    style.lineHeight !== undefined &&
    (!Number.isFinite(style.lineHeight) || style.lineHeight <= 0)
  ) {
    throw new Error(`Text ${id} lineHeight 必须是正数`)
  }
  if (style.letterSpacing !== undefined && !Number.isFinite(style.letterSpacing)) {
    throw new Error(`Text ${id} letterSpacing 必须是有限数字`)
  }
  if (style.maxWidth !== undefined && (!Number.isFinite(style.maxWidth) || style.maxWidth <= 0)) {
    throw new Error(`Text ${id} maxWidth 必须是正数`)
  }
  if (style.align !== undefined && !['left', 'center', 'right'].includes(style.align)) {
    throw new Error(`Text ${id} align 无效: ${String(style.align)}`)
  }
  if (style.anchor !== undefined && !['top-left', 'baseline', 'center'].includes(style.anchor)) {
    throw new Error(`Text ${id} anchor 无效: ${String(style.anchor)}`)
  }
}

/** 效果包里的文本长度上限：一段文字会按字形铺满图集页，必须有个上限。 */
export function assertTextLength(label: string, text: string): void {
  if (text.length > MSDF_MAX_TEXT_CHARACTERS) {
    throw new Error(`${label} text 超过 ${MSDF_MAX_TEXT_CHARACTERS} 字符上限`)
  }
}

function validateGlyphTransform(id: string, transform: GlyphTransform): void {
  if (
    transform.position &&
    (transform.position.length !== 2 || transform.position.some((value) => !Number.isFinite(value)))
  ) {
    throw new Error(`Glyph ${id} position 需要两个有限数字`)
  }
  if (
    transform.scale &&
    (transform.scale.length !== 2 || transform.scale.some((value) => !Number.isFinite(value)))
  ) {
    throw new Error(`Glyph ${id} scale 需要两个有限数字`)
  }
  if (
    transform.color &&
    (transform.color.length !== 4 ||
      transform.color.some((value) => !Number.isFinite(value) || value < 0 || value > 1))
  ) {
    throw new Error(`Glyph ${id} color 需要四个 0 到 1 的数字`)
  }
  if (transform.rotation !== undefined && !Number.isFinite(transform.rotation)) {
    throw new Error(`Glyph ${id} rotation 必须是有限数字`)
  }
  if (
    transform.opacity !== undefined &&
    (!Number.isFinite(transform.opacity) || transform.opacity < 0 || transform.opacity > 1)
  ) {
    throw new Error(`Glyph ${id} opacity 必须在 0 到 1 之间`)
  }
  if (
    transform.reveal !== undefined &&
    (!Number.isFinite(transform.reveal) || transform.reveal < 0 || transform.reveal > 1)
  ) {
    throw new Error(`Glyph ${id} reveal 必须在 0 到 1 之间`)
  }
}
function normalizeDepthDescriptor(
  id: string,
  value: RenderTargetDescriptor['depth'],
): RenderTargetResource['depth'] {
  if (value === undefined || value === false) return undefined
  if (value === true) return { format: 'depth24', sampled: false }
  if (value.format !== 'depth16' && value.format !== 'depth24' && value.format !== 'depth32f') {
    throw new Error(`Render target ${id} depth.format 无效: ${String(value.format)}`)
  }
  if (value.sampled !== undefined && typeof value.sampled !== 'boolean') {
    throw new Error(`Render target ${id} depth.sampled 必须是布尔值`)
  }
  if (
    value.clear !== undefined &&
    (!Number.isFinite(value.clear) || value.clear < 0 || value.clear > 1)
  ) {
    throw new Error(`Render target ${id} depth.clear 必须在 0 到 1 之间`)
  }
  return {
    format: value.format,
    sampled: value.sampled === true,
    ...(value.clear !== undefined ? { clear: value.clear } : {}),
  }
}

export class RenderPassBuilder {
  readonly pass: RenderPass

  constructor(id: string, depthState?: DepthState) {
    this.pass = {
      id,
      reads: [],
      colors: [],
      writes: [],
      commands: [],
      depthState,
    }
  }

  read(resource: ResourceId): this {
    if (!this.pass.reads.includes(resource)) this.pass.reads.push(resource)
    return this
  }

  write(resource: ResourceId): this {
    if (!this.pass.writes.includes(resource)) this.pass.writes.push(resource)
    return this
  }

  color(
    resource: ResourceId,
    attachment = 'color',
    clear?: [number, number, number, number],
  ): this {
    this.pass.colors.push({ resource, attachment, ...(clear ? { clear } : {}) })
    if (!this.pass.writes.includes(resource)) this.pass.writes.push(resource)
    return this
  }

  setDepth(state?: DepthState): this {
    this.pass.depthState = state
    return this
  }

  setRaster(state?: RasterState): this {
    this.pass.raster = state
    return this
  }

  clear(color: [number, number, number, number]): this {
    this.pass.commands.push({ type: 'clear', color })
    return this
  }

  clearColor(attachment: string, color: [number, number, number, number]): this {
    if (!this.pass.clearColors) this.pass.clearColors = {}
    this.pass.clearColors[attachment] = color
    return this
  }

  clearDepth(value: number): this {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error('clearDepth 必须在 0 到 1 之间')
    }
    this.pass.clearDepth = value
    return this
  }

  drawMesh(options: Omit<DrawMeshCommand, 'type'>): DrawMeshCommand {
    this.readUniformResources(options.uniforms)
    const command: DrawMeshCommand = { type: 'mesh', ...options }
    this.pass.commands.push(command)
    return command
  }

  drawText(options: Omit<DrawTextCommand, 'type'>): DrawTextCommand {
    const command: DrawTextCommand = { type: 'text', ...options }
    this.pass.commands.push(command)
    return command
  }

  drawGlyphRun(options: Omit<DrawGlyphRunCommand, 'type'>): DrawGlyphRunCommand {
    const command: DrawGlyphRunCommand = { type: 'glyph-run', ...options }
    this.pass.commands.push(command)
    return command
  }

  drawVector(options: Omit<DrawVectorCommand, 'type'>): DrawVectorCommand {
    const command: DrawVectorCommand = { type: 'vector', ...options }
    this.pass.commands.push(command)
    return command
  }

  private readUniformResources(uniforms?: UniformBindings): void {
    for (const binding of Object.values(uniforms ?? {})) {
      if (binding.type !== 'sampler2D') continue
      if (typeof binding.value === 'string') {
        this.read(binding.value)
      } else if (isSamplerReference(binding.value)) {
        this.read(binding.value.name)
      }
    }
  }
}

export class RenderGraphBuilder {
  private readonly resources = new Map<ResourceId, RenderResource>()
  private readonly materials = new Map<MaterialId, MaterialDefinition>()
  private readonly passes: RenderPass[] = []
  private idCounter = 0
  private sealed = false

  texture(id: ResourceId, descriptor: TextureDescriptor): ResourceId {
    this.assertNewResource(id)
    validateTextureDescriptor(id, descriptor)
    this.resources.set(id, { id, kind: 'texture', descriptor })
    return id
  }

  imageTexture(id: ResourceId, descriptor: TextureDescriptor & { source: string }): ResourceId {
    this.assertNewResource(id)
    validateTextureDescriptor(id, descriptor)
    if (!descriptor.source) throw new Error(`Image texture ${id} 需要 source`)
    this.resources.set(id, { id, kind: 'image-texture', descriptor })
    return id
  }

  externalTexture(id: ResourceId): ResourceId {
    const existing = this.resources.get(id)
    if (existing) {
      if (existing.kind !== 'external-texture') {
        throw new Error(`External texture ${id} 与已有资源冲突`)
      }
      return id
    }
    this.resources.set(id, {
      id,
      kind: 'external-texture',
      descriptor: { width: 'viewport', height: 'viewport', format: 'rgba8' },
    })
    return id
  }

  outputTarget(id: ResourceId): ResourceId {
    const existing = this.resources.get(id)
    if (existing) {
      if (existing.kind !== 'output-target') {
        throw new Error(`Output target ${id} 与已有资源冲突`)
      }
      return id
    }
    this.resources.set(id, { id, kind: 'output-target' })
    return id
  }

  renderTarget(id: ResourceId, descriptor: Partial<RenderTargetDescriptor> = {}): ResourceId {
    this.assertNewResource(id)
    const normalized: RenderTargetDescriptor = {
      width: descriptor.width ?? 'viewport',
      height: descriptor.height ?? 'viewport',
      ...descriptor,
      format: descriptor.format ?? 'rgba8',
    }
    validateTextureDescriptor(id, normalized)
    const depth = normalizeDepthDescriptor(id, normalized.depth)
    const resource: RenderTargetResource = {
      id,
      kind: 'render-target',
      descriptor: normalized,
      colors: [{ name: 'color', format: normalized.format, colorSpace: normalized.colorSpace }],
      ...(depth ? { depth } : {}),
    }
    this.resources.set(id, resource)
    return id
  }

  vertexBuffer(
    id: ResourceId,
    descriptor: {
      data?: number[]
      capacity?: number
      count?: number
      type?: BufferDataType
      usage?: 'static' | 'dynamic'
    },
  ): ResourceId {
    return this.buffer(id, 'vertex', descriptor)
  }

  indexBuffer(
    id: ResourceId,
    descriptor: {
      data?: number[]
      capacity?: number
      count?: number
      type?: BufferDataType
      usage?: 'static' | 'dynamic'
    },
  ): ResourceId {
    return this.buffer(id, 'index', descriptor)
  }

  mesh(id: ResourceId, descriptor: Omit<MeshResource, 'id' | 'kind'>): ResourceId {
    this.assertNewResource(id)
    if (descriptor.topology !== 'triangles' && descriptor.topology !== 'triangle-strip') {
      throw new Error(`Mesh ${id} topology 必须为 triangles 或 triangle-strip`)
    }
    if (!Number.isInteger(descriptor.vertexCount) || descriptor.vertexCount <= 0) {
      throw new Error(`Mesh ${id} vertexCount 必须为正整数`)
    }
    this.resources.set(id, { id, kind: 'mesh', ...descriptor })
    return id
  }

  program(id: MaterialId, definition: MaterialDefinition): MaterialId {
    const existing = this.materials.get(id)
    if (
      existing &&
      (existing.vertex !== definition.vertex || existing.fragment !== definition.fragment)
    ) {
      throw new Error(`Program ${id} 已存在且源码不同`)
    }
    this.assertStructureOpen(`Program ${id}`)
    this.materials.set(id, definition)
    return id
  }

  font(id: ResourceId, definition: FontDefinition): ResourceId {
    this.assertNewResource(id)
    const family = definition.family.trim()
    if (!family) throw new Error(`Font ${id} 需要非空 family`)
    const source = definition.source?.trim()
    const { pageSize, padding } = resolveMsdfAtlasLayout(id, definition.atlas)
    const resource: FontResource = {
      id,
      kind: 'font',
      family,
      ...(source ? { source } : {}),
      ...(definition.features ? { features: [...definition.features] } : {}),
      atlas: { pageSize, padding },
    }
    this.resources.set(id, resource)
    return id
  }

  updateFontData(id: ResourceId, data: Uint8Array): void {
    const font = this.resources.get(id)
    if (!font || font.kind !== 'font') throw new Error(`未知字体: ${id}`)
    if (
      data.length < 12 ||
      ![0x00010000, 0x4f54544f].includes(
        new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0),
      )
    ) {
      throw new Error(`字体 ${id} 需要独立的 TTF/OTF 二进制数据`)
    }
    font.data = data
  }

  textLayout(id: ResourceId, definition: Omit<TextLayoutResource, 'id' | 'kind'>): ResourceId {
    this.assertNewResource(id)
    const font = this.resources.get(definition.font)
    if (!font || font.kind !== 'font')
      throw new Error(`Text ${id} 引用未知字体: ${definition.font}`)
    if (typeof definition.text !== 'string') throw new Error(`Text ${id} text 必须是字符串`)
    assertTextLength(`Text ${id}`, definition.text)
    validateTextStyle(id, definition.style)
    if (
      definition.position.length !== 2 ||
      definition.position.some((value) => !Number.isFinite(value))
    ) {
      throw new Error(`Text ${id} position 需要两个有限数字`)
    }
    this.resources.set(id, {
      id,
      kind: 'text-layout',
      font: definition.font,
      text: definition.text,
      style: definition.style,
      position: definition.position,
    })
    return id
  }

  updateTextLayout(
    id: ResourceId,
    patch: {
      text?: string
      style?: Partial<TextStyle>
      position?: [number, number]
    },
  ): void {
    const resource = this.resources.get(id)
    if (!resource || resource.kind !== 'text-layout') throw new Error(`未知 Text: ${id}`)
    if (patch.text !== undefined) {
      if (typeof patch.text !== 'string') throw new Error(`Text ${id} text 必须是字符串`)
      assertTextLength(`Text ${id}`, patch.text)
      resource.text = patch.text
    }
    if (patch.style !== undefined) {
      const style = { ...resource.style, ...patch.style }
      validateTextStyle(id, style)
      resource.style = style
    }
    if (patch.position !== undefined) {
      if (patch.position.length !== 2 || patch.position.some((value) => !Number.isFinite(value))) {
        throw new Error(`Text ${id} position 需要两个有限数字`)
      }
      resource.position = patch.position
    }
  }

  glyphRun(
    id: ResourceId,
    definition: Omit<GlyphRunResource, 'id' | 'kind' | 'transforms'> & {
      transforms?: GlyphTransform[]
    },
  ): ResourceId {
    this.assertNewResource(id)
    const font = this.resources.get(definition.font)
    if (!font || font.kind !== 'font') {
      throw new Error(`GlyphRun ${id} 引用未知字体: ${definition.font}`)
    }
    if (definition.atlas !== 'msdf') {
      throw new Error(`GlyphRun ${id} 只支持 msdf atlas`)
    }
    if (!Number.isFinite(definition.size) || definition.size <= 0) {
      throw new Error(`GlyphRun ${id} size 必须是正数`)
    }
    if (typeof definition.text !== 'string') {
      throw new Error(`GlyphRun ${id} text 必须是字符串`)
    }
    assertTextLength(`GlyphRun ${id}`, definition.text)
    const transforms = definition.transforms ?? []
    transforms.forEach((transform, index) => validateGlyphTransform(`${id}[${index}]`, transform))
    this.resources.set(id, {
      id,
      kind: 'glyph-run',
      font: definition.font,
      text: definition.text,
      size: definition.size,
      atlas: 'msdf',
      transforms,
    })
    return id
  }

  updateGlyphRun(
    id: ResourceId,
    patch: Partial<Pick<GlyphRunResource, 'text' | 'size' | 'transforms'>>,
  ): void {
    const resource = this.resources.get(id)
    if (!resource || resource.kind !== 'glyph-run') throw new Error(`未知 GlyphRun: ${id}`)
    if (patch.text !== undefined) {
      if (typeof patch.text !== 'string') {
        throw new Error(`GlyphRun ${id} text 必须是字符串`)
      }
      assertTextLength(`GlyphRun ${id}`, patch.text)
      resource.text = patch.text
      resource.transforms = []
    }
    if (patch.size !== undefined) {
      if (!Number.isFinite(patch.size) || patch.size <= 0) {
        throw new Error(`GlyphRun ${id} size 必须是正数`)
      }
      resource.size = patch.size
    }
    if (patch.transforms !== undefined) {
      patch.transforms.forEach((transform, index) =>
        validateGlyphTransform(`${id}[${index}]`, transform),
      )
      resource.transforms = patch.transforms
    }
  }

  getGlyphRun(id: ResourceId): GlyphRunResource | undefined {
    const resource = this.resources.get(id)
    return resource?.kind === 'glyph-run' ? resource : undefined
  }

  vector(id: ResourceId, document: SvgDocument): ResourceId {
    this.assertNewResource(id)
    const resource: VectorResource = { id, kind: 'vector', document }
    this.resources.set(id, resource)
    return id
  }

  addPass(pass: RenderPass): this {
    this.assertStructureOpen(`Pass ${pass.id}`)
    if (this.passes.some((item) => item.id === pass.id)) {
      throw new Error(`Pass 已存在: ${pass.id}`)
    }
    this.passes.push(pass)
    return this
  }

  getResource(id: ResourceId): RenderResource | undefined {
    return this.resources.get(id)
  }

  nextResourceId(prefix: string): ResourceId {
    this.idCounter += 1
    return `__${prefix}_${this.idCounter}`
  }

  compile(output: ResourceId): RenderGraph {
    if (!this.resources.has(output)) throw new Error(`Graph 输出不存在: ${output}`)
    this.normalizePassOutputs()
    this.validatePasses()
    const producers = this.collectProducers()
    if (!producers.has(output) && !producers.has(attachmentKey(output, 'color'))) {
      throw new Error(`Graph 输出没有生产者: ${output}`)
    }
    return {
      resources: new Map(this.resources),
      materials: new Map(this.materials),
      passes: this.topologicalOrder(producers),
      output,
    }
  }

  /**
   * 封存结构：`setup()` 结束后调用，之后只允许更新已有资源的内容（`updateBuffer`、
   * `updateTextLayout`、`updateGlyphRun`…）和句柄状态，不允许再新建资源或材质。
   *
   * 这样资源数量由效果包声明决定，`render()` 里逐帧创建资源的写法会在第一个调用点报错，
   * 而不是把 builder、WebGL 对象和绘制命令一起无限累积。
   */
  seal(): void {
    this.sealed = true
  }

  get materialDefinitions(): ReadonlyMap<MaterialId, MaterialDefinition> {
    return this.materials
  }

  private assertStructureOpen(label: string): void {
    if (this.sealed) {
      throw new Error(`${label} 必须在 setup() 之前创建；render() 里只能更新已有句柄`)
    }
  }

  private assertNewResource(id: ResourceId): void {
    if (typeof id !== 'string' || !id) throw new Error('资源名必须是非空字符串')
    this.assertStructureOpen(`资源 ${id}`)
    if (this.resources.has(id)) throw new Error(`资源已存在: ${id}`)
  }

  private buffer(
    id: ResourceId,
    bufferKind: 'vertex' | 'index',
    descriptor: {
      data?: number[]
      capacity?: number
      count?: number
      type?: BufferDataType
      usage?: 'static' | 'dynamic'
    },
  ): ResourceId {
    this.assertNewResource(id)
    const data = descriptor.data ?? []
    if (!data.every((value) => Number.isFinite(value))) {
      throw new Error(`Buffer ${id} data 必须全部为有限数字`)
    }
    const type = descriptor.type ?? (bufferKind === 'vertex' ? 'float32' : 'uint16')
    if (bufferKind === 'index' && (type === 'float32' || type === 'uint8')) {
      throw new Error(`Index buffer ${id} 必须使用 uint16 或 uint32`)
    }
    const capacity = descriptor.capacity ?? data.length
    if (!Number.isInteger(capacity) || capacity <= 0 || capacity < data.length) {
      throw new Error(`Buffer ${id} capacity 必须是覆盖 data 的正整数`)
    }
    if ((descriptor.usage ?? 'static') === 'static' && data.length === 0) {
      throw new Error(`Static buffer ${id} 不能为空`)
    }
    const count = descriptor.count ?? data.length
    if (!Number.isInteger(count) || count < 0 || count > capacity) {
      throw new Error(`Buffer ${id} count 必须在 0 到 capacity 之间`)
    }
    const resource: BufferResource = {
      id,
      kind: 'buffer',
      bufferKind,
      descriptor: {
        data: [...data, ...new Array(capacity - data.length).fill(0)],
        capacity,
        count,
        type,
        usage: descriptor.usage ?? 'static',
        dirtyRanges: [{ offset: 0, length: capacity }],
      },
    }
    this.resources.set(id, resource)
    return id
  }

  updateBuffer(id: ResourceId, data: number[], offset = 0): void {
    const resource = this.resources.get(id)
    if (!resource || resource.kind !== 'buffer') throw new Error(`未知 Buffer: ${id}`)
    if (resource.descriptor.usage !== 'dynamic') throw new Error(`Buffer ${id} 不是 dynamic`)
    if (!data.every((value) => Number.isFinite(value))) {
      throw new Error(`Buffer ${id} 更新值必须为有限数字`)
    }
    const capacity = resource.descriptor.capacity
    if (!Number.isInteger(offset) || offset < 0 || offset + data.length > capacity) {
      throw new Error(`Buffer ${id} 更新超出 capacity`)
    }
    resource.descriptor.data.splice(offset, data.length, ...data)
    resource.descriptor.count = Math.max(resource.descriptor.count, offset + data.length)
    this.markDirty(resource, offset, data.length)
  }

  setBufferData(id: ResourceId, data: number[]): void {
    const resource = this.resources.get(id)
    if (!resource || resource.kind !== 'buffer') throw new Error(`未知 Buffer: ${id}`)
    if (resource.descriptor.usage !== 'dynamic') throw new Error(`Buffer ${id} 不是 dynamic`)
    if (data.length > resource.descriptor.capacity) {
      throw new Error(`Buffer ${id} 数据超出 capacity`)
    }
    this.updateBuffer(id, data, 0)
    resource.descriptor.data.fill(0, data.length)
    resource.descriptor.count = data.length
    this.markDirty(resource, data.length, resource.descriptor.capacity - data.length)
  }

  setBufferCount(id: ResourceId, count: number): void {
    const resource = this.resources.get(id)
    if (!resource || resource.kind !== 'buffer') throw new Error(`未知 Buffer: ${id}`)
    if (!Number.isInteger(count) || count < 0 || count > resource.descriptor.capacity) {
      throw new Error(`Buffer ${id} count 必须在 0 到 capacity 之间`)
    }
    resource.descriptor.count = count
  }

  private markDirty(resource: BufferResource, offset: number, length: number): void {
    if (length <= 0) return
    const ranges = resource.descriptor.dirtyRanges ?? (resource.descriptor.dirtyRanges = [])
    const merged: Array<{ offset: number; length: number }> = []
    for (const range of [...ranges, { offset, length }].sort(
      (left, right) => left.offset - right.offset,
    )) {
      const previous = merged[merged.length - 1]
      if (previous && range.offset <= previous.offset + previous.length) {
        previous.length =
          Math.max(previous.offset + previous.length, range.offset + range.length) - previous.offset
      } else {
        merged.push({ ...range })
      }
    }
    resource.descriptor.dirtyRanges = merged
  }

  private normalizePassOutputs(): void {
    for (const pass of this.passes) {
      if (pass.colors.length > 0) continue
      for (const targetId of pass.writes) {
        const target = this.resources.get(targetId)
        if (target?.kind === 'render-target') {
          for (const color of target.colors) {
            pass.colors.push({ resource: targetId, attachment: color.name })
          }
        } else if (target?.kind === 'output-target') {
          pass.colors.push({ resource: targetId, attachment: 'color' })
        }
      }
    }
  }

  private validatePasses(): void {
    for (const pass of this.passes) {
      if (pass.colors.length === 0) {
        throw new Error(`Pass ${pass.id} 必须写入至少一个颜色附件`)
      }
      const resources = new Set([
        ...pass.reads,
        ...pass.writes,
        ...pass.colors.map((color) => color.resource),
      ])
      for (const id of resources) {
        if (!this.resources.has(id)) throw new Error(`Pass ${pass.id} 引用未知资源: ${id}`)
      }

      const outputs = new Set(
        pass.colors.map((color) => attachmentKey(color.resource, color.attachment)),
      )
      for (const input of pass.reads) {
        const resource = this.resources.get(input)
        if (
          resource?.kind === 'external-texture' ||
          resource?.kind === 'texture' ||
          resource?.kind === 'image-texture'
        ) {
          continue
        }
        if (outputs.has(attachmentKey(input, 'color')) || outputs.has(input)) {
          throw new Error(`Pass ${pass.id} 不能读取自己写入的附件: ${input}`)
        }
      }

      if (pass.depthState?.enabled) {
        const target = this.resources.get(pass.colors[0]?.resource ?? '')
        if (target?.kind !== 'render-target' || !target.depth) {
          throw new Error(`Pass ${pass.id} 启用深度测试但没有深度附件`)
        }
        if (pass.depthState.func && !DEPTH_FUNCS.has(pass.depthState.func)) {
          throw new Error(`Pass ${pass.id} 深度函数无效: ${pass.depthState.func}`)
        }
      }

      for (const command of pass.commands) {
        if (command.type === 'clear') continue
        if (command.type === 'text') {
          this.validateTextCommand(pass.id, command)
          continue
        }
        if (command.type === 'glyph-run') {
          this.validateGlyphRunCommand(pass.id, command)
          continue
        }
        if (command.type === 'vector') {
          this.validateVectorCommand(pass.id, command)
          continue
        }
        this.validateMeshCommand(pass.id, command)
        this.validateUniforms(pass.id, command.uniforms)
      }
    }
  }

  private validateTextCommand(passId: string, command: DrawTextCommand): void {
    const layout = this.resources.get(command.layout)
    if (!layout || layout.kind !== 'text-layout') {
      throw new Error(`Pass ${passId} 引用未知 Text: ${command.layout}`)
    }
    const font = this.resources.get(layout.font)
    if (!font || font.kind !== 'font') {
      throw new Error(`Pass ${passId} 的 Text ${layout.id} 引用未知字体: ${layout.font}`)
    }
    if (!font.data) throw new Error(`Font ${font.id} 没有加载 TTF/OTF 数据`)
    this.validateTextBlend(passId, command.blend)
  }

  private validateGlyphRunCommand(passId: string, command: DrawGlyphRunCommand): void {
    const run = this.resources.get(command.run)
    if (!run || run.kind !== 'glyph-run') {
      throw new Error(`Pass ${passId} 引用未知 GlyphRun: ${command.run}`)
    }
    const font = this.resources.get(run.font)
    if (!font || font.kind !== 'font') {
      throw new Error(`Pass ${passId} 的 GlyphRun ${run.id} 引用未知字体: ${run.font}`)
    }
    if (!font.data) throw new Error(`Font ${font.id} 没有加载 TTF/OTF 数据`)
    this.validateTextBlend(passId, command.blend)
  }

  private validateVectorCommand(passId: string, command: DrawVectorCommand): void {
    const document = this.resources.get(command.document)
    if (!document || document.kind !== 'vector') {
      throw new Error(`Pass ${passId} 引用未知 Vector: ${command.document}`)
    }
    if (
      command.transform.length !== 6 ||
      command.transform.some((value) => !Number.isFinite(value))
    ) {
      throw new Error(`Pass ${passId} 的 Vector transform 需要六个有限数字`)
    }
    if (command.width !== undefined && (!Number.isFinite(command.width) || command.width <= 0)) {
      throw new Error(`Pass ${passId} 的 Vector width 必须是正数`)
    }
    if (command.height !== undefined && (!Number.isFinite(command.height) || command.height <= 0)) {
      throw new Error(`Pass ${passId} 的 Vector height 必须是正数`)
    }
    if (!Number.isFinite(command.opacity) || command.opacity < 0 || command.opacity > 1) {
      throw new Error(`Pass ${passId} 的 Vector opacity 必须在 0 到 1 之间`)
    }
  }

  private validateTextBlend(passId: string, blend: DrawTextCommand['blend']): void {
    if (blend !== undefined && !['alpha', 'premultiplied', 'additive'].includes(blend)) {
      throw new Error(`Pass ${passId} 的文本 blend 无效: ${String(blend)}`)
    }
  }

  private validateMeshCommand(passId: string, command: DrawMeshCommand): void {
    const mesh = this.resources.get(command.mesh)
    if (!mesh || mesh.kind !== 'mesh') {
      throw new Error(`Pass ${passId} 引用未知 Mesh: ${command.mesh}`)
    }
    if (!this.materials.has(command.program)) {
      throw new Error(`Pass ${passId} 引用未知 Program: ${command.program}`)
    }
    for (const [semantic, bufferId] of Object.entries(mesh.vertexBuffers)) {
      const buffer = this.resources.get(bufferId)
      if (!buffer || buffer.kind !== 'buffer' || buffer.bufferKind !== 'vertex') {
        throw new Error(`Mesh ${mesh.id} 的 ${semantic} 顶点 buffer 无效: ${bufferId}`)
      }
      const layout = mesh.attributes?.[semantic]
      if (
        layout &&
        (!Number.isInteger(layout.components) || layout.components < 1 || layout.components > 4)
      ) {
        throw new Error(`Mesh ${mesh.id} 的 ${semantic} components 必须在 1 到 4 之间`)
      }
    }
    if (mesh.indexBuffer) {
      const index = this.resources.get(mesh.indexBuffer)
      if (!index || index.kind !== 'buffer' || index.bufferKind !== 'index') {
        throw new Error(`Mesh ${mesh.id} 的 index buffer 无效: ${mesh.indexBuffer}`)
      }
    }
    if (
      command.instanceCount !== undefined &&
      (!Number.isInteger(command.instanceCount) || command.instanceCount < 0)
    ) {
      throw new Error(`Pass ${passId} instanceCount 必须是非负整数`)
    }
    this.validateBlend(passId, command.blend)
  }

  private validateUniforms(passId: string, uniforms?: UniformBindings): void {
    for (const [name, binding] of Object.entries(uniforms ?? {})) {
      if (!binding || typeof binding.type !== 'string') {
        throw new Error(`Pass ${passId} uniform ${name} 无效`)
      }
      if (binding.type === 'sampler2D') {
        const reference =
          typeof binding.value === 'string' ? { name: binding.value, offset: 0 } : binding.value
        if (!isSamplerReference(reference)) {
          throw new Error(`Pass ${passId} sampler uniform ${name} 必须引用纹理资源`)
        }
        const resource = this.resources.get(reference.name)
        if (
          !resource ||
          (resource.kind !== 'external-texture' &&
            resource.kind !== 'texture' &&
            resource.kind !== 'image-texture' &&
            resource.kind !== 'render-target')
        ) {
          throw new Error(`Pass ${passId} sampler uniform ${name} 引用无效纹理: ${reference.name}`)
        }
        if (
          reference.depth &&
          (resource.kind !== 'render-target' || resource.depth?.sampled !== true)
        ) {
          throw new Error(
            `Pass ${passId} sampler uniform ${name} 需要 depth.sampled 的 render target: ${reference.name}`,
          )
        }
        continue
      }

      if (
        typeof binding.value === 'string' ||
        (binding.value && !Array.isArray(binding.value) && typeof binding.value === 'object')
      ) {
        throw new Error(`Pass ${passId} uniform ${name} 不能使用资源 ID`)
      }
      const values = Array.isArray(binding.value) ? binding.value : [binding.value]
      const expected = UNIFORM_LENGTHS[binding.type]
      if (
        !expected ||
        values.length !== expected ||
        !values.every((value) => Number.isFinite(value))
      ) {
        throw new Error(`Pass ${passId} uniform ${name} 的 ${binding.type} 值无效`)
      }
    }
  }

  private validateBlend(passId: string, blend?: BlendState): void {
    if (!blend) return
    for (const key of ['srcRGB', 'dstRGB', 'srcAlpha', 'dstAlpha'] as const) {
      const factor = blend[key]
      if (factor !== undefined && !BLEND_FACTORS.has(factor)) {
        throw new Error(`Pass ${passId} blend.${key} 无效: ${String(factor)}`)
      }
    }
    for (const key of ['equationRGB', 'equationAlpha'] as const) {
      const equation = blend[key]
      if (equation !== undefined && !BLEND_EQUATIONS.has(equation)) {
        throw new Error(`Pass ${passId} blend.${key} 无效: ${String(equation)}`)
      }
    }
    if (
      blend.color !== undefined &&
      (blend.color.length !== 4 || !blend.color.every((value) => Number.isFinite(value)))
    ) {
      throw new Error(`Pass ${passId} blend.color 需要四个有限数字`)
    }
  }

  private collectProducers(): Map<string, string> {
    const producers = new Map<string, string>()
    for (const pass of this.passes) {
      for (const color of pass.colors) {
        const key = attachmentKey(color.resource, color.attachment)
        if (producers.has(key)) throw new Error(`资源存在多个生产者: ${key}`)
        producers.set(key, pass.id)
      }
      for (const write of pass.writes) {
        if (!producers.has(write)) producers.set(write, pass.id)
      }
    }
    return producers
  }

  private topologicalOrder(producers: Map<string, string>): RenderPass[] {
    const byId = new Map(this.passes.map((pass) => [pass.id, pass]))
    const dependencies = new Map<string, Set<string>>()
    for (const pass of this.passes) {
      const deps = new Set<string>()
      for (const input of pass.reads) {
        const producer = producers.get(input) ?? producers.get(attachmentKey(input, 'color'))
        if (producer && producer !== pass.id) deps.add(producer)
      }
      dependencies.set(pass.id, deps)
    }

    const result: RenderPass[] = []
    const remaining = new Set(this.passes.map((pass) => pass.id))
    while (remaining.size > 0) {
      const ready = [...remaining].filter((id) =>
        [...(dependencies.get(id) ?? [])].every((dependency) => !remaining.has(dependency)),
      )
      if (ready.length === 0) throw new Error('Render Graph 存在依赖环')
      for (const id of ready) {
        remaining.delete(id)
        const pass = byId.get(id)
        if (pass) result.push(pass)
      }
    }
    return result
  }
}

export function isColorAttachment(resource: RenderResource): resource is RenderTargetResource {
  return resource.kind === 'render-target'
}

export function isTextureResource(resource: RenderResource): resource is TextureResource {
  return resource.kind === 'texture' || resource.kind === 'image-texture'
}

export function isSupportedTopology(topology: string): topology is PrimitiveTopology {
  return topology === 'triangles' || topology === 'triangle-strip'
}

export function normalizeVertexAttributeLayout(
  value: unknown,
  label: string,
): VertexAttributeLayout {
  if (!value || typeof value !== 'object') throw new Error(`${label} 必须是对象`)
  const raw = value as Record<string, unknown>
  if (raw.normalized !== undefined && typeof raw.normalized !== 'boolean') {
    throw new Error(`${label}.normalized 必须是布尔值`)
  }
  const components = Number(raw.components ?? 0)
  if (![1, 2, 3, 4].includes(components)) {
    throw new Error(`${label}.components 必须是 1 到 4`)
  }
  return {
    components: components as 1 | 2 | 3 | 4,
    type: raw.type as BufferDataType | undefined,
    normalized: raw.normalized === true,
    stride: raw.stride === undefined ? undefined : Number(raw.stride),
    offset: raw.offset === undefined ? undefined : Number(raw.offset),
    divisor: raw.divisor === undefined ? undefined : Number(raw.divisor),
  }
}

export type { ColorAttachmentRef }

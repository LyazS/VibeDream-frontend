/** 自定义效果首版 Render Graph 契约。只覆盖 stateless 全屏/网格绘制所需资源。 */
import type { SubjectTrackSample, CustomEffectSlotState, CustomEffectTiming } from '../../types'

import type { SvgDocument } from '../svg/document'
import type { VectorPlan } from '../vector/compiler'
import type { Matrix } from '../vector/math'

export type ResourceId = string
export type MaterialId = string

export type ColorFormat = 'rgba8' | 'r8' | 'rgba16f' | 'rgba32f' | 'r16f'
export type DepthFormat = 'depth16' | 'depth24' | 'depth32f'
export type ColorSpace = 'linear' | 'srgb'
export type BufferDataType = 'float32' | 'uint8' | 'uint16' | 'uint32'
export type PrimitiveTopology = 'triangles' | 'triangle-strip'
export type UniformType =
  | 'float'
  | 'vec2'
  | 'vec3'
  | 'vec4'
  | 'int'
  | 'ivec2'
  | 'ivec3'
  | 'ivec4'
  | 'mat4'
  | 'sampler2D'
export type DepthFunc =
  | 'never'
  | 'less'
  | 'equal'
  | 'lequal'
  | 'greater'
  | 'notequal'
  | 'gequal'
  | 'always'
export type BlendFactor =
  | 'zero'
  | 'one'
  | 'src-color'
  | 'one-minus-src-color'
  | 'dst-color'
  | 'one-minus-dst-color'
  | 'src-alpha'
  | 'one-minus-src-alpha'
  | 'dst-alpha'
  | 'one-minus-dst-alpha'
  | 'constant-color'
  | 'one-minus-constant-color'
  | 'constant-alpha'
  | 'one-minus-constant-alpha'
  | 'src-alpha-saturate'
export type BlendEquation = 'add' | 'subtract' | 'reverse-subtract' | 'min' | 'max'

export interface BlendState {
  enabled?: boolean
  srcRGB?: BlendFactor
  dstRGB?: BlendFactor
  srcAlpha?: BlendFactor
  dstAlpha?: BlendFactor
  equationRGB?: BlendEquation
  equationAlpha?: BlendEquation
  color?: [number, number, number, number]
}

export interface DepthState {
  enabled?: boolean
  func?: DepthFunc
  write?: boolean
  clear?: number
}

export interface RasterState {
  cull?: 'back' | 'front' | 'none'
  frontFace?: 'ccw' | 'cw'
  polygonOffset?: { factor: number; units: number }
}

export interface TextureDescriptor {
  width: number | 'viewport'
  height: number | 'viewport'
  format: ColorFormat
  /** `srgb` 仅支持 `rgba8`，渲染和采样时由 GPU 自动完成 sRGB 转换。 */
  colorSpace?: ColorSpace
  source?: string
  data?: number[] | Uint8Array | Float32Array
  minFilter?: 'nearest' | 'linear'
  magFilter?: 'nearest' | 'linear'
  wrapS?: 'clamp-to-edge' | 'repeat' | 'mirrored-repeat'
  wrapT?: 'clamp-to-edge' | 'repeat' | 'mirrored-repeat'
  /** 生成完整 mip 链；采样器使用 mipmap 过滤。渲染 target 在每次 pass 后重建 mip。 */
  mipmaps?: boolean
  /** 请求各向异性过滤；上下文不支持 EXT_texture_filter_anisotropic 时按 1x 处理。 */
  anisotropy?: number
}

export interface RenderTargetDescriptor extends Omit<TextureDescriptor, 'source' | 'data'> {
  depth?: boolean | { format: DepthFormat; sampled?: boolean; clear?: number }
}

export interface TextureResource {
  id: ResourceId
  kind: 'texture' | 'image-texture'
  descriptor: TextureDescriptor
}

export interface ExternalTextureResource {
  id: ResourceId
  kind: 'external-texture'
  descriptor: TextureDescriptor
}

export interface OutputTargetResource {
  id: ResourceId
  kind: 'output-target'
}

export interface RenderTargetResource {
  id: ResourceId
  kind: 'render-target'
  descriptor: RenderTargetDescriptor
  colors: Array<{ name: string; format: ColorFormat; colorSpace?: ColorSpace }>
  depth?: { format: DepthFormat; sampled?: boolean; clear?: number }
}

export interface BufferResource {
  id: ResourceId
  kind: 'buffer'
  bufferKind: 'vertex' | 'index'
  descriptor: {
    data: number[]
    capacity: number
    count: number
    type: BufferDataType
    usage: 'static' | 'dynamic'
    dirtyRanges?: Array<{ offset: number; length: number }>
  }
}

export interface VertexAttributeLayout {
  components: 1 | 2 | 3 | 4
  type?: BufferDataType
  normalized?: boolean
  stride?: number
  offset?: number
  divisor?: number
}

export interface MeshResource {
  id: ResourceId
  kind: 'mesh'
  vertexBuffers: Record<string, ResourceId>
  indexBuffer?: ResourceId
  topology: PrimitiveTopology
  vertexCount: number
  indexCount?: number
  attributes?: Record<string, VertexAttributeLayout>
}

export type TextBlend = 'alpha' | 'premultiplied' | 'additive'

export interface FontDefinition {
  /** 展示名；字体轮廓来自二进制 TTF/OTF 数据。 */
  family: string
  /** 可选的 TTF/OTF/WOFF 地址；省略时使用内置默认字体。 */
  source?: string
  features?: string[]
  atlas?: { pageSize?: number; padding?: number }
}

export interface FontResource extends FontDefinition {
  id: ResourceId
  kind: 'font'
  data?: Uint8Array
}

export interface TextStyle {
  size: number
  color: [number, number, number, number]
  lineHeight?: number
  letterSpacing?: number
  maxWidth?: number
  align?: 'left' | 'center' | 'right'
  anchor?: 'top-left' | 'baseline' | 'center'
}

export interface TextLayoutResource {
  id: ResourceId
  kind: 'text-layout'
  font: ResourceId
  text: string
  style: TextStyle
  position: [number, number]
}

export interface GlyphTransform {
  position?: [number, number]
  scale?: [number, number]
  rotation?: number
  color?: [number, number, number, number]
  opacity?: number
  reveal?: number
}

export interface GlyphRunResource {
  id: ResourceId
  kind: 'glyph-run'
  font: ResourceId
  text: string
  size: number
  atlas: 'msdf'
  transforms: GlyphTransform[]
}

export type AffineMatrix = Matrix

export interface VectorResource {
  id: ResourceId
  kind: 'vector'
  document: SvgDocument
}

export type RenderResource =
  | TextureResource
  | ExternalTextureResource
  | OutputTargetResource
  | RenderTargetResource
  | BufferResource
  | MeshResource
  | FontResource
  | TextLayoutResource
  | GlyphRunResource
  | VectorResource

export interface MaterialDefinition {
  vertex: string
  fragment: string
  /** 供诊断面板定位 Shader 编译错误。 */
  vertexPath?: string
  fragmentPath?: string
  vertexInputs?: Record<string, string>
}

export interface ColorAttachmentRef {
  resource: ResourceId
  attachment: string
  clear?: [number, number, number, number]
}

/**
 * 采样器引用。`depth: true` 采样 render target 的深度附件，
 * 要求对应 `depth.sampled === true`。
 */
export interface SamplerTextureReference {
  name: string
  offset: number
  depth?: boolean
}

export type UniformValue = number | number[] | string | SamplerTextureReference

export interface UniformBinding {
  type: UniformType
  value: UniformValue
}

export type UniformBindings = Record<string, UniformBinding>

export interface DrawMeshCommand {
  type: 'mesh'
  mesh: ResourceId
  program: MaterialId
  uniforms?: UniformBindings
  blend?: BlendState
  enabled?: boolean
  instanceCount?: number
}

export interface ClearCommand {
  type: 'clear'
  color: [number, number, number, number]
}

export interface DrawTextCommand {
  type: 'text'
  layout: ResourceId
  blend?: TextBlend
  enabled?: boolean
}

export interface DrawGlyphRunCommand {
  type: 'glyph-run'
  run: ResourceId
  blend?: TextBlend
  enabled?: boolean
}

export interface DrawVectorCommand {
  type: 'vector'
  document: ResourceId
  transform: Matrix
  width?: number
  height?: number
  opacity: number
  enabled?: boolean
  compiledPlan?: VectorPlan
}

export type RenderCommand =
  | DrawMeshCommand
  | ClearCommand
  | DrawTextCommand
  | DrawGlyphRunCommand
  | DrawVectorCommand

export interface RenderPass {
  id: string
  reads: ResourceId[]
  colors: ColorAttachmentRef[]
  writes: ResourceId[]
  commands: RenderCommand[]
  depthState?: DepthState
  raster?: RasterState
  clearColors?: Record<string, [number, number, number, number]>
  clearDepth?: number
}

export interface RenderGraph {
  resources: Map<ResourceId, RenderResource>
  materials: Map<MaterialId, MaterialDefinition>
  passes: RenderPass[]
  output: ResourceId
}

/** 传给 JavaScript `render(ctx, state)` 的宿主上下文。 */
export interface CustomEffectFrameContext extends CustomEffectTiming {
  width: number
  height: number
  params: Record<string, unknown>
  /** 纹理槽位状态，key 与 external texture 名一致。 */
  slots: Record<string, CustomEffectSlotState>
  subjectTracks: Record<string, SubjectTrackSample>
}

export interface HostTextureBinding {
  texture: WebGLTexture
  width: number
  height: number
}

export interface ExecuteGraphOptions {
  width: number
  height: number
  outputFramebuffer: WebGLFramebuffer | null
  hostTextures: Map<ResourceId, HostTextureBinding>
  time: number
}

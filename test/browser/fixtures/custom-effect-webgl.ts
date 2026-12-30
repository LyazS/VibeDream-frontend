import { effectHelp } from '@/core/agent/ptc/sdk/effectHelp'
import { getCustomEffectParamDefaults, parseCustomEffectConfig } from '@/core/custom-effects/config'
import { computeCustomEffectTiming } from '@/core/custom-effects/timing'
import { JsRenderRuntime } from '@/core/custom-effects/runtime/js/JsRenderRuntime'
import {
  WebGLExecutor,
  getRenderResourceTexture,
} from '@/core/custom-effects/runtime/render-graph/webgl-executor'
import {
  RenderGraphBuilder,
  RenderPassBuilder,
} from '@/core/custom-effects/runtime/render-graph/graph'
import {
  CUSTOM_EFFECT_PRESETS,
  createCustomEffectPresetBinaryAssets,
  createCustomEffectPresetFiles,
  createCustomEffectPresetImageAssets,
} from '@/core/custom-effects/templates'
import { getCustomEffectSlotParamKeys } from '@/core/custom-effects/textureSlots'
import type { CustomEffectSlotState } from '@/core/custom-effects/types'

function timingAt(frame: number) {
  return computeCustomEffectTiming({ timelineStartTime: 0, timelineEndTime: 31 }, frame, 30)
}

const WIDTH = 64
const HEIGHT = 64

interface SmokeResult {
  ok: boolean
  error?: string
  blankDiff?: number
  guidePixels?: number[][]
  diffs: Record<string, number>
  corners?: Record<string, number[]>
  imageCorners?: Record<string, number[]>
  svgAssetPixel?: number[]
  dataUrlError?: string
  stateRestored?: boolean
  halfFloatError?: number
  /** 转场槽位验收：wipe 模式左右半帧颜色、清空槽位后的主屏兜底。 */
  slotTransition?: {
    first: number[]
    last: number[]
    left: number[]
    right: number[]
    fallback: number[]
  }
  resourceFeature?: {
    glError: number
    minFilter: number
    anisotropy: number | null
    anisotropySupported: boolean
    srgbRaw: number[]
    outputPixel: number[]
  }
}

function numbersEqual(actual: Float32Array, expected: number[]): boolean {
  return expected.every((value, index) => Math.abs(actual[index] - value) < 1e-5)
}

function createInputTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const size = 8
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const index = (y * size + x) * 4
      const left = x < size / 2
      const bottom = y < size / 2
      const color = bottom
        ? left
          ? [0, 0, 255]
          : [255, 255, 255]
        : left
          ? [255, 0, 0]
          : [0, 255, 0]
      data.set([...color, 255], index)
    }
  }

  const texture = gl.createTexture()
  if (!texture) throw new Error('failed to create input texture')
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data)
  return texture
}

function createOutputTarget(gl: WebGL2RenderingContext): {
  texture: WebGLTexture
  framebuffer: WebGLFramebuffer
} {
  const texture = gl.createTexture()
  const framebuffer = gl.createFramebuffer()
  if (!texture || !framebuffer) throw new Error('failed to create output target')
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, WIDTH, HEIGHT, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error('output framebuffer incomplete')
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  return { texture, framebuffer }
}

function readPixels(gl: WebGL2RenderingContext, framebuffer: WebGLFramebuffer): Uint8Array {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4)
  gl.readPixels(0, 0, WIDTH, HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  return pixels
}

function pixelAt(pixels: Uint8Array, x: number, y: number): number[] {
  const index = (y * WIDTH + x) * 4
  return [pixels[index], pixels[index + 1], pixels[index + 2], pixels[index + 3]]
}

function averageRgbDiff(left: Uint8Array, right: Uint8Array): number {
  let total = 0
  for (let index = 0; index < left.length; index += 4) {
    total += Math.abs(left[index] - right[index])
    total += Math.abs(left[index + 1] - right[index + 1])
    total += Math.abs(left[index + 2] - right[index + 2])
  }
  return total / (WIDTH * HEIGHT * 3)
}

interface RunPresetOptions {
  files?: Record<string, string>
  frame?: number
  /** 覆盖默认参数；槽位值由宿主注入的 hostTextures 决定。 */
  params?: Record<string, unknown>
  /** 槽位纹理与状态；key 为 config.json 中声明的 texture 参数名。 */
  slots?: {
    textures: Map<string, { texture: WebGLTexture; width: number; height: number }>
    states: Record<string, CustomEffectSlotState>
  }
}

async function runPreset(
  gl: WebGL2RenderingContext,
  inputTexture: WebGLTexture,
  output: { texture: WebGLTexture; framebuffer: WebGLFramebuffer },
  presetId: string,
  options: RunPresetOptions = {},
): Promise<{ pixels: Uint8Array; stateRestored: boolean }> {
  const preset = CUSTOM_EFFECT_PRESETS.find((candidate) => candidate.id === presetId)
  if (!preset) throw new Error(`unknown preset: ${presetId}`)
  const files: Record<string, string | Uint8Array> = {
    ...createCustomEffectPresetFiles(preset),
    ...options.files,
  }
  for (const asset of createCustomEffectPresetImageAssets(preset)) {
    files[asset.path] = asset.bytes
  }
  for (const asset of createCustomEffectPresetBinaryAssets(preset)) {
    files[asset.path] = asset.bytes
  }
  const runtime = new JsRenderRuntime()
  const executor = new WebGLExecutor(gl)

  // 未显式提供槽位纹理时，按 1×1 透明黑补位：生产渲染器同样总是为每个槽位注入纹理。
  const slotFallbackTexture = gl.createTexture()
  if (!slotFallbackTexture) throw new Error('failed to create slot fallback texture')
  gl.bindTexture(gl.TEXTURE_2D, slotFallbackTexture)
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([0, 0, 0, 0]),
  )

  const dummyTexture = gl.createTexture()
  if (!dummyTexture) throw new Error('failed to create state texture')
  gl.bindTexture(gl.TEXTURE_2D, dummyTexture)

  gl.activeTexture(gl.TEXTURE3)
  gl.bindTexture(gl.TEXTURE_2D, dummyTexture)
  gl.viewport(5, 6, 32, 32)
  gl.disable(gl.BLEND)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.clearColor(0.1, 0.2, 0.3, 0.4)
  gl.clearDepth(0.25)
  gl.blendColor(0.5, 0.4, 0.3, 0.2)
  gl.enable(gl.POLYGON_OFFSET_FILL)
  gl.polygonOffset(1.5, 2.5)

  try {
    await runtime.compile(files['main.js'] as string, files, {
      externalTextures: getCustomEffectSlotParamKeys(preset.effectParams),
    })
    const hostTextures = new Map<string, { texture: WebGLTexture; width: number; height: number }>([
      ['MAIN_INPUT', { texture: inputTexture, width: WIDTH, height: HEIGHT }],
    ])
    for (const [key, binding] of options.slots?.textures ?? []) {
      hostTextures.set(key, binding)
    }
    for (const key of getCustomEffectSlotParamKeys(preset.effectParams)) {
      if (!hostTextures.has(key)) {
        hostTextures.set(key, { texture: slotFallbackTexture, width: 1, height: 1 })
      }
    }
    const timing = timingAt(options.frame ?? 15)
    const graph = await runtime.buildGraph({
      timing,
      width: WIDTH,
      height: HEIGHT,
      params: options.params ?? {},
      slots: options.slots?.states,
    })
    await executor.execute(graph, {
      width: WIDTH,
      height: HEIGHT,
      outputFramebuffer: output.framebuffer,
      hostTextures,
      time: timing.time,
    })

    const viewport = gl.getParameter(gl.VIEWPORT) as Int32Array
    const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE) as number
    const binding = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null
    const stateRestored =
      viewport[0] === 5 &&
      viewport[1] === 6 &&
      viewport[2] === 32 &&
      viewport[3] === 32 &&
      activeTexture === gl.TEXTURE3 &&
      binding === dummyTexture &&
      gl.getParameter(gl.CURRENT_PROGRAM) === null &&
      gl.getParameter(gl.FRAMEBUFFER_BINDING) === null &&
      !gl.isEnabled(gl.BLEND) &&
      numbersEqual(gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array, [0.1, 0.2, 0.3, 0.4]) &&
      Math.abs((gl.getParameter(gl.DEPTH_CLEAR_VALUE) as number) - 0.25) < 1e-6 &&
      numbersEqual(gl.getParameter(gl.BLEND_COLOR) as Float32Array, [0.5, 0.4, 0.3, 0.2]) &&
      gl.isEnabled(gl.POLYGON_OFFSET_FILL) &&
      Math.abs((gl.getParameter(gl.POLYGON_OFFSET_FACTOR) as number) - 1.5) < 1e-6 &&
      Math.abs((gl.getParameter(gl.POLYGON_OFFSET_UNITS) as number) - 2.5) < 1e-6

    return { pixels: readPixels(gl, output.framebuffer), stateRestored }
  } finally {
    executor.destroy()
    await runtime.close()
    gl.deleteTexture(dummyTexture)
    gl.deleteTexture(slotFallbackTexture)
  }
}

async function testHalfFloatTexture(gl: WebGL2RenderingContext): Promise<number> {
  const builder = new RenderGraphBuilder()
  builder.texture('half', {
    width: 2,
    height: 2,
    format: 'rgba16f',
    data: [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1],
  })
  const output = builder.outputTarget('__half_output__')
  const pass = new RenderPassBuilder('half-output')
  pass.write(output)
  builder.addPass(pass.pass)
  const graph = builder.compile(output)
  const executor = new WebGLExecutor(gl)

  try {
    while (gl.getError() !== gl.NO_ERROR) {
      // Clear stale errors before validating the upload.
    }
    await executor.execute(graph, {
      width: 2,
      height: 2,
      outputFramebuffer: null,
      hostTextures: new Map(),
      time: 0,
    })
    return gl.getError()
  } finally {
    executor.destroy()
  }
}

const TEST_IMAGE_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAGElEQVR42gXBgQEAAATAoPjc5VMiaUeXPENwB37ljBtyAAAAAElFTkSuQmCC'

function createTestImageBytes(): Uint8Array {
  const binary = atob(TEST_IMAGE_BASE64)
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

function createImageEffectFiles(bytes: Uint8Array): Record<string, string | Uint8Array> {
  return {
    'main.js': `export function setup() {
  const image = rg.imageTexture("image", {
    source: "assets/colors.png", minFilter: "nearest", magFilter: "nearest"
  })
  const vertices = rg.vertexBuffer({
    data: [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1],
    type: "float32"
  })
  const quad = rg.mesh({
    vertexBuffers: { position: vertices },
    vertexCount: 6,
    attributes: { position: { components: 2, type: "float32" } }
  })
  rg.program("imageEffect", { vertex: "shaders/fullscreen.vert", fragment: "shaders/image.frag" })
  rg.outputTarget().addDrawCell("image", {
    mesh: quad, program: "imageEffect", textures: { u_image: image }
  })
}
export function render(ctx, state) {}
`,
    'shaders/fullscreen.vert': `#version 300 es
in vec2 a_position;
out vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`,
    'shaders/image.frag': `#version 300 es
precision highp float;

uniform sampler2D u_image;
in vec2 v_uv;
out vec4 outColor;

void main() {
  outColor = texture(u_image, v_uv);
}
`,
    'assets/colors.png': bytes,
  }
}

async function testImageTexture(gl: WebGL2RenderingContext): Promise<Record<string, number[]>> {
  const files = createImageEffectFiles(createTestImageBytes())
  const runtime = new JsRenderRuntime()
  const executor = new WebGLExecutor(gl)
  const output = createOutputTarget(gl)

  try {
    await runtime.compile(files['main.js'] as string, files, {
      declaredFiles: Object.keys(files),
    })
    const graph = await runtime.buildGraph({
      timing: timingAt(0),
      width: WIDTH,
      height: HEIGHT,
      params: {},
    })
    await executor.execute(graph, {
      width: WIDTH,
      height: HEIGHT,
      outputFramebuffer: output.framebuffer,
      hostTextures: new Map(),
      time: 0,
    })

    const pixels = readPixels(gl, output.framebuffer)
    return {
      bottomLeft: pixelAt(pixels, 8, 8),
      bottomRight: pixelAt(pixels, 56, 8),
      topLeft: pixelAt(pixels, 8, 56),
      topRight: pixelAt(pixels, 56, 56),
    }
  } finally {
    executor.destroy()
    await runtime.close()
    gl.deleteTexture(output.texture)
    gl.deleteFramebuffer(output.framebuffer)
  }
}

async function testSvgAsset(gl: WebGL2RenderingContext): Promise<number[]> {
  const files = {
    'main.js': `export function setup() {
  const badge = rg.svg("badge", { source: "assets/badge.svg" })
  rg.outputTarget().addVectorCell("badge", { svg: badge, width: 64, height: 64 })
}
export function render(ctx, state) {}
`,
    'assets/badge.svg': new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#22d3ee"/></svg>',
    ),
  }
  const runtime = new JsRenderRuntime()
  const executor = new WebGLExecutor(gl)
  const output = createOutputTarget(gl)

  try {
    await runtime.compile(files['main.js'], files, {
      declaredFiles: Object.keys(files),
    })
    const graph = await runtime.buildGraph({
      timing: timingAt(0),
      width: WIDTH,
      height: HEIGHT,
      params: {},
    })
    gl.bindFramebuffer(gl.FRAMEBUFFER, output.framebuffer)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)

    await executor.execute(graph, {
      width: WIDTH,
      height: HEIGHT,
      outputFramebuffer: output.framebuffer,
      hostTextures: new Map(),
      time: 0,
    })

    return pixelAt(readPixels(gl, output.framebuffer), 32, 32)
  } finally {
    executor.destroy()
    await runtime.close()
    gl.deleteTexture(output.texture)
    gl.deleteFramebuffer(output.framebuffer)
  }
}

async function testDataUrlImage(gl: WebGL2RenderingContext): Promise<string> {
  const builder = new RenderGraphBuilder()
  builder.imageTexture('data-url-image', {
    width: 2,
    height: 2,
    format: 'rgba8',
    source: 'data:image/png;base64,AAAA',
  })
  const output = builder.outputTarget('__data_url_output__')
  const pass = new RenderPassBuilder('data-url-output')
  pass.write(output)
  builder.addPass(pass.pass)
  const graph = builder.compile(output)
  const executor = new WebGLExecutor(gl)

  try {
    await executor.execute(graph, {
      width: 2,
      height: 2,
      outputFramebuffer: null,
      hostTextures: new Map(),
      time: 0,
    })
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  } finally {
    executor.destroy()
  }
}
async function testResourceFeatures(
  gl: WebGL2RenderingContext,
  output: { texture: WebGLTexture; framebuffer: WebGLFramebuffer },
): Promise<NonNullable<SmokeResult['resourceFeature']>> {
  const source = `export function setup() {
  const scene = rg.renderTarget("scene", {
    width: 8, height: 8, format: "rgba8", colorSpace: "srgb", mipmaps: true,
    minFilter: "linear", magFilter: "linear", anisotropy: 4,
    depth: { format: "depth24", sampled: true, clear: 1 }
  })
  scene.setDepth({ enabled: true, func: "lequal", write: true, clear: 1 })
  const vertices = rg.vertexBuffer({
    data: [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1],
    type: "float32"
  })
  const quad = rg.mesh({
    vertexBuffers: { position: vertices },
    vertexCount: 6,
    attributes: { position: { components: 2, type: "float32" } }
  })
  rg.program("sceneProgram", { vertex: "shaders/fullscreen.vert", fragment: "shaders/scene.frag" })
  rg.program("readProgram", { vertex: "shaders/fullscreen.vert", fragment: "shaders/read.frag" })
  scene.addDrawCell("scene", { mesh: quad, program: "sceneProgram" })
  rg.outputTarget().addDrawCell("read", {
    mesh: quad, program: "readProgram",
    textures: { u_scene: scene, u_depth: { name: "scene", depth: true } }
  })
}
export function render(ctx, state) {}
`
  const files = {
    'main.js': source,
    'shaders/fullscreen.vert': `#version 300 es
in vec2 a_position;
out vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`,
    'shaders/scene.frag': `#version 300 es
precision highp float;
out vec4 outColor;

void main() {
  outColor = vec4(0.5, 0.25, 0.125, 1.0);
}
`,
    'shaders/read.frag': `#version 300 es
precision highp float;

uniform sampler2D u_scene;
uniform sampler2D u_depth;
in vec2 v_uv;
out vec4 outColor;

void main() {
  vec4 color = textureLod(u_scene, v_uv, 1.0);
  float depth = texture(u_depth, v_uv).r;
  outColor = vec4(color.rgb, depth);
}
`,
  }
  const runtime = new JsRenderRuntime()
  const executor = new WebGLExecutor(gl)
  let probeFramebuffer: WebGLFramebuffer | null = null
  const assertNoGlError = (label: string): void => {
    const code = gl.getError()
    if (code !== gl.NO_ERROR) throw new Error(`GL error at ${label}: ${code}`)
  }

  try {
    while (gl.getError() !== gl.NO_ERROR) {
      // Clear stale errors before validating this execution.
    }
    await runtime.compile(source, files, {
      declaredFiles: Object.keys(files),
      entryPath: 'main.js',
    })
    const graph = await runtime.buildGraph({
      timing: timingAt(0),
      width: WIDTH,
      height: HEIGHT,
      params: {},
    })
    await executor.execute(graph, {
      width: WIDTH,
      height: HEIGHT,
      outputFramebuffer: output.framebuffer,
      hostTextures: new Map(),
      time: 0,
    })
    assertNoGlError('execute')

    const targetTexture = getRenderResourceTexture(graph.resources.get('scene'), graph, executor)
    if (!targetTexture) throw new Error('missing scene target texture')

    const extension = gl.getExtension('EXT_texture_filter_anisotropic') as {
      TEXTURE_MAX_ANISOTROPY_EXT: number
    } | null
    const targetIsTexture = gl.isTexture(targetTexture)
    // runPreset leaves its deleted dummy texture bound to a state unit; bind the
    // probe texture before querying sampler parameters.
    gl.bindTexture(gl.TEXTURE_2D, targetTexture)
    assertNoGlError(`bind target (isTexture=${targetIsTexture})`)
    const activeMinFilter = gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER) as number
    assertNoGlError('min filter')
    const anisotropy = extension
      ? (gl.getTexParameter(gl.TEXTURE_2D, extension.TEXTURE_MAX_ANISOTROPY_EXT) as number)
      : null
    assertNoGlError('anisotropy')

    probeFramebuffer = gl.createFramebuffer()
    if (!probeFramebuffer) throw new Error('failed to create probe framebuffer')
    gl.bindFramebuffer(gl.FRAMEBUFFER, probeFramebuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, targetTexture, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('probe framebuffer incomplete')
    }
    const raw = new Uint8Array(4)
    gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, raw)
    assertNoGlError('probe readPixels')
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.deleteFramebuffer(probeFramebuffer)
    probeFramebuffer = null

    const outputPixel = pixelAt(readPixels(gl, output.framebuffer), 32, 32)
    assertNoGlError('output readPixels')
    return {
      glError: gl.getError(),
      minFilter: activeMinFilter,
      anisotropy,
      anisotropySupported: !!extension,
      srgbRaw: [...raw],
      outputPixel,
    }
  } finally {
    if (probeFramebuffer) gl.deleteFramebuffer(probeFramebuffer)
    executor.destroy()
    await runtime.close()
  }
}

function createSolidTexture(gl: WebGL2RenderingContext, color: number[]): WebGLTexture {
  const texture = gl.createTexture()
  if (!texture) throw new Error('failed to create slot texture')
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  const data = new Uint8Array(WIDTH * HEIGHT * 4)
  for (let index = 0; index < data.length; index += 4) {
    data.set([...color, 255], index)
  }
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, WIDTH, HEIGHT, 0, gl.RGBA, gl.UNSIGNED_BYTE, data)
  return texture
}

function slotState(width: number, height: number, active: boolean): CustomEffectSlotState {
  return { assigned: active, active, width, height }
}

/**
 * 转场槽位验收：wipe 模式在 progress=0.5 时左半帧应是 A、右半帧应是 B；
 * 清空槽位后槽位按透明黑处理，两个槽位都不可用时回落到主屏。
 */
async function testSlotTransition(
  gl: WebGL2RenderingContext,
  inputTexture: WebGLTexture,
  output: { texture: WebGLTexture; framebuffer: WebGLFramebuffer },
): Promise<NonNullable<SmokeResult['slotTransition']>> {
  const fromTexture = createSolidTexture(gl, [255, 0, 0])
  const toTexture = createSolidTexture(gl, [0, 0, 255])
  const params = { mode: 'wipe', softness: 0.02 }

  try {
    const renderBound = (frame: number) =>
      runPreset(gl, inputTexture, output, 'crossfade-transition', {
        frame,
        params,
        slots: {
          textures: new Map([
            ['from', { texture: fromTexture, width: WIDTH, height: HEIGHT }],
            ['to', { texture: toTexture, width: WIDTH, height: HEIGHT }],
          ]),
          states: { from: slotState(WIDTH, HEIGHT, true), to: slotState(WIDTH, HEIGHT, true) },
        },
      })

    const bound = await renderBound(15)
    const last = await renderBound(30)
    const first = await renderBound(0)
    const fallback = await runPreset(gl, inputTexture, output, 'crossfade-transition', {
      params,
      slots: {
        textures: new Map(),
        states: { from: slotState(1, 1, false), to: slotState(1, 1, false) },
      },
    })

    // 采样点取上半帧：主屏输入该处是绿色，A 是红色、B 是蓝色，三者互不相同。
    return {
      first: pixelAt(first.pixels, 56, 48),
      last: pixelAt(last.pixels, 8, 48),
      left: pixelAt(bound.pixels, 8, 48),
      right: pixelAt(bound.pixels, 56, 48),
      fallback: pixelAt(fallback.pixels, 56, 48),
    }
  } finally {
    gl.deleteTexture(fromTexture)
    gl.deleteTexture(toTexture)
  }
}

async function main(): Promise<SmokeResult> {
  const canvas = document.getElementById('effect-canvas') as HTMLCanvasElement | null
  if (!canvas) throw new Error('missing canvas')
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true })
  if (!gl) throw new Error('WebGL2 unavailable')

  const inputTexture = createInputTexture(gl)
  const output = createOutputTarget(gl)
  const diffs: Record<string, number> = {}
  let stateRestored = true
  const halfFloatError = await testHalfFloatTexture(gl)

  const blank = await runPreset(gl, inputTexture, output, 'blank')
  const blankPixels = blank.pixels
  stateRestored &&= blank.stateRestored
  diffs.blank = 0

  for (const preset of CUSTOM_EFFECT_PRESETS) {
    if (preset.id === 'blank') continue
    const result = await runPreset(gl, inputTexture, output, preset.id)
    diffs[preset.id] = averageRgbDiff(result.pixels, blankPixels)
    stateRestored &&= result.stateRestored
  }

  // 直接使用 Agent 查询到的源码，检查示例与空白模板、WebGL 的兼容性。
  const guide = effectHelp('effect-js/example')!
  const [config, main, fragment] = Array.from(
    guide.matchAll(/```(?:json|js|glsl)\n([\s\S]+?)```/g),
    (m) => m[1]!,
  )
  const manifest = parseCustomEffectConfig(config!)
  const files = {
    'config.json': config!,
    [manifest.entry]: main!,
    'shaders/effect.frag': fragment!,
  }
  const params = getCustomEffectParamDefaults(manifest.params)
  const guidePixels = []
  for (const frame of [0, 15, 30]) {
    const result = await runPreset(gl, inputTexture, output, 'blank', { frame, files, params })
    guidePixels.push(pixelAt(result.pixels, 8, 8))
  }

  const slotTransition = await testSlotTransition(gl, inputTexture, output)
  const imageCorners = await testImageTexture(gl)
  const svgAssetPixel = await testSvgAsset(gl)
  const dataUrlError = await testDataUrlImage(gl)
  const resourceFeature = await testResourceFeatures(gl, output)

  const corners = {
    bottomLeft: pixelAt(blankPixels, 8, 8),
    bottomRight: pixelAt(blankPixels, 56, 8),
    topLeft: pixelAt(blankPixels, 8, 56),
    topRight: pixelAt(blankPixels, 56, 56),
  }

  gl.deleteTexture(inputTexture)
  gl.deleteTexture(output.texture)
  gl.deleteFramebuffer(output.framebuffer)

  return {
    ok: true,
    guidePixels,
    blankDiff: averageRgbDiff(blankPixels, blankPixels),
    diffs,
    corners,
    imageCorners,
    svgAssetPixel,
    dataUrlError,
    stateRestored,
    halfFloatError,
    slotTransition,
    resourceFeature,
  }
}

void main()
  .then((result) => {
    ;(window as unknown as { __CUSTOM_EFFECT_SMOKE__: SmokeResult }).__CUSTOM_EFFECT_SMOKE__ =
      result
  })
  .catch((error: unknown) => {
    ;(window as unknown as { __CUSTOM_EFFECT_SMOKE__: SmokeResult }).__CUSTOM_EFFECT_SMOKE__ = {
      ok: false,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      diffs: {},
    }
  })

import { LuaRenderRuntime } from '@/core/custom-effects/runtime/lua/LuaRenderRuntime'
import { WebGLExecutor } from '@/core/custom-effects/runtime/render-graph/webgl-executor'
import {
  RenderGraphBuilder,
  RenderPassBuilder,
} from '@/core/custom-effects/runtime/render-graph/graph'
import {
  CUSTOM_EFFECT_PRESETS,
  createCustomEffectPresetFiles,
} from '@/core/custom-effects/templates'

const WIDTH = 64
const HEIGHT = 64

interface SmokeResult {
  ok: boolean
  error?: string
  blankDiff?: number
  diffs: Record<string, number>
  corners?: Record<string, number[]>
  stateRestored?: boolean
  halfFloatError?: number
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

async function runPreset(
  gl: WebGL2RenderingContext,
  inputTexture: WebGLTexture,
  output: { texture: WebGLTexture; framebuffer: WebGLFramebuffer },
  presetId: string,
): Promise<{ pixels: Uint8Array; stateRestored: boolean }> {
  const preset = CUSTOM_EFFECT_PRESETS.find((candidate) => candidate.id === presetId)
  if (!preset) throw new Error(`unknown preset: ${presetId}`)
  const files = createCustomEffectPresetFiles(preset)
  const runtime = new LuaRenderRuntime()
  const executor = new WebGLExecutor(gl)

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
    await runtime.compile(files['main.lua'], files)
    const graph = await runtime.buildGraph({
      progress: 0.5,
      width: WIDTH,
      height: HEIGHT,
      frame: 15,
      fps: 30,
      params: {},
    })
    await executor.execute(graph, {
      width: WIDTH,
      height: HEIGHT,
      outputFramebuffer: output.framebuffer,
      hostTextures: new Map([
        ['MAIN_INPUT', { texture: inputTexture, width: WIDTH, height: HEIGHT }],
      ]),
      frame: 15,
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
      frame: 0,
    })
    return gl.getError()
  } finally {
    executor.destroy()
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
    blankDiff: averageRgbDiff(blankPixels, blankPixels),
    diffs,
    corners,
    stateRestored,
    halfFloatError,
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

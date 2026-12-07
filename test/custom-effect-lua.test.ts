import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { LuaRenderRuntime } from '@/core/custom-effects/runtime/lua/LuaRenderRuntime'
import {
  CUSTOM_EFFECT_PRESETS,
  createCustomEffectPresetBinaryAssets,
  createCustomEffectPresetFiles,
  createCustomEffectPresetImageAssets,
} from '@/core/custom-effects/templates'

const wasmUrl = fileURLToPath(new URL('../node_modules/wasmoon/dist/glue.wasm', import.meta.url))
const defaultFont = readFileSync(new URL('../public/fonts/NotoSansSC-Regular.otf', import.meta.url))

function createRuntime(): LuaRenderRuntime {
  return new LuaRenderRuntime({ wasmUrl, loadFont: async () => defaultFont })
}

// SVG parsing needs a browser DOMParser; vector presets are covered by Playwright.
const presetIds = CUSTOM_EFFECT_PRESETS.map((preset) => preset.id).filter(
  (id) => id !== 'vector-badge' || typeof DOMParser !== 'undefined',
)

describe('custom effect Lua runtime', () => {
  it.each(presetIds)(
    'runs setup and render for preset %s and builds a MAIN_INPUT graph',
    async (presetId) => {
      const preset = CUSTOM_EFFECT_PRESETS.find((candidate) => candidate.id === presetId)!
      const files: Record<string, string | Uint8Array> = {
        ...createCustomEffectPresetFiles(preset),
      }
      for (const asset of createCustomEffectPresetImageAssets(preset)) {
        files[asset.path] = asset.bytes
      }
      for (const asset of createCustomEffectPresetBinaryAssets(preset)) {
        files[asset.path] = asset.bytes
      }
      const runtime = createRuntime()

      try {
        await runtime.compile(files['main.lua'] as string, files)
        const graph = await runtime.buildGraph({
          progress: 0.5,
          width: 320,
          height: 180,
          frame: 15,
          fps: 30,
          params: {},
        })

        expect(graph.resources.get('MAIN_INPUT')?.kind).toBe('external-texture')
        expect(graph.passes.length).toBeGreaterThan(0)
        const outputPass = graph.passes.find((pass) =>
          pass.writes.some((resource) => graph.resources.get(resource)?.kind === 'output-target'),
        )
        expect(outputPass).toBeTruthy()
        expect(outputPass?.commands.length).toBeGreaterThan(0)
      } finally {
        await runtime.close()
      }
    },
  )

  it('builds a 3D LUT texture and binds it to the effect pass', async () => {
    const preset = CUSTOM_EFFECT_PRESETS.find((candidate) => candidate.id === 'lut-grade')!
    const files: Record<string, string | Uint8Array> = {
      ...createCustomEffectPresetFiles(preset),
    }
    for (const asset of createCustomEffectPresetBinaryAssets(preset)) {
      files[asset.path] = asset.bytes
    }
    const runtime = createRuntime()

    try {
      await runtime.compile(files['main.lua'] as string, files)
      const graph = await runtime.buildGraph({
        progress: 0.5,
        width: 320,
        height: 180,
        frame: 15,
        fps: 30,
        params: { intensity: 0.5 },
      })

      const lut = graph.resources.get('cinematic')
      expect(lut?.kind).toBe('texture')
      if (lut?.kind !== 'texture') return
      expect(lut.descriptor).toMatchObject({ width: 64, height: 8, format: 'rgba8' })
      expect(lut.descriptor.data).toBeInstanceOf(Uint8Array)
      expect((lut.descriptor.data as Uint8Array).length).toBe(64 * 8 * 4)

      const draw = graph.passes
        .flatMap((pass) => pass.commands)
        .find((command) => command.type === 'mesh')
      if (!draw || draw.type !== 'mesh') throw new Error('missing mesh command')
      expect(draw.uniforms?.u_lut).toEqual({
        type: 'sampler2D',
        value: { name: 'cinematic', offset: 0 },
      })
      expect(draw.uniforms?.u_lut_size).toEqual({ type: 'float', value: 8 })
      expect(draw.uniforms?.u_intensity).toEqual({ type: 'float', value: 0.5 })
    } finally {
      await runtime.close()
    }
  })

  it('builds text and glyph-run commands from the Lua SDK', async () => {
    const runtime = createRuntime()
    const files = {
      'main.lua': `local rg = require("render_graph")

local mainInput = rg.externalTexture("MAIN_INPUT")
local output = rg.outputTarget()
local font = rg.font("ui", { family = "Noto Sans SC" })
local title = output:addTextCell("title", {
  font = font,
  text = "hello",
  size = 32,
  position = { 10, 20 },
  color = { 1, 1, 1, 1 }
})
local glyphs = output:addGlyphRun("glyph", { font = font, text = "AB", size = 40 })

function setup()
  return {}
end

function render(ctx, state)
  title:setText("frame " .. ctx.frame)
  glyphs:setGlyph(1, { position = { 20, 30 }, reveal = ctx.progress })
end
`,
    }

    try {
      await runtime.compile(files['main.lua'], files)
      const graph = await runtime.buildGraph({
        progress: 0.5,
        width: 320,
        height: 180,
        frame: 15,
        fps: 30,
        params: {},
      })
      const commands = graph.passes.flatMap((pass) => pass.commands)
      expect(commands.map((command) => command.type)).toEqual(['text', 'glyph-run'])
      expect(graph.resources.get('ui')?.kind).toBe('font')
      const glyphCommand = commands.find((command) => command.type === 'glyph-run')
      if (!glyphCommand || glyphCommand.type !== 'glyph-run') throw new Error('missing glyph run')
      const glyphRun = graph.resources.get(glyphCommand.run)
      expect(glyphRun?.kind).toBe('glyph-run')
      if (glyphRun?.kind === 'glyph-run') {
        expect(glyphRun.transforms[0]).toMatchObject({ position: [20, 30], reveal: 0.5 })
      }
    } finally {
      await runtime.close()
    }
  })

  it('rejects SVG sources that are not declared in config.files', async () => {
    const runtime = createRuntime()
    const files = {
      'main.lua': `local rg = require("render_graph")

rg.externalTexture("MAIN_INPUT")
rg.outputTarget()
rg.svg("icon", { source = "assets/icon.svg" })

function setup() return {} end
function render(ctx, state) end
`,
      'assets/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    }

    try {
      await expect(
        runtime.compile(files['main.lua'], files, {
          declaredFiles: ['main.lua'],
        }),
      ).rejects.toThrow(/未在 config\.json files 中声明/)
    } finally {
      await runtime.close()
    }
  })

  it('exposes numeric effect params as Lua uniforms', async () => {
    const preset = CUSTOM_EFFECT_PRESETS[0]
    const files = createCustomEffectPresetFiles(preset)
    const runtime = createRuntime()

    try {
      await runtime.compile(files['main.lua'], files)
      const graph = await runtime.buildGraph({
        progress: 0.5,
        width: 320,
        height: 180,
        frame: 15,
        fps: 30,
        params: { intensity: 0.5, speed: 2, angle: 90 },
      })

      const draw = graph.passes
        .flatMap((pass) => pass.commands)
        .find((command) => command.type === 'mesh')
      if (!draw || draw.type !== 'mesh') throw new Error('missing mesh command')

      expect(draw.uniforms?.u_intensity).toEqual({ type: 'float', value: 0.5 })
      expect(draw.uniforms?.u_time).toEqual({ type: 'float', value: 1 })
      expect(draw.uniforms?.u_angle).toEqual({ type: 'float', value: Math.PI / 2 })
    } finally {
      await runtime.close()
    }
  })

  it('registers sampler uniforms set after draw cell creation as dependencies', async () => {
    const runtime = createRuntime()
    const files = {
      'main.lua': `local rg = require("render_graph")

rg.renderTarget("aux", { width = 4, height = 4, format = "rgba8" })

local vertices = rg.vertexBuffer({
  data = { -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1 },
  type = "float32"
})

local quad = rg.mesh({
  vertexBuffers = { position = vertices },
  vertexCount = 6,
  attributes = { position = { components = 2, type = "float32" } }
})

rg.program("p", {
  vertex = "shaders/fullscreen.vert",
  fragment = "shaders/effect.frag"
})

local output = rg.outputTarget()
local cell = output:addDrawCell("out", { mesh = quad, program = "p" })

function setup()
  return {}
end

function render(ctx, state)
  cell:setUniform("u_aux", { type = "sampler2D", value = "aux" })
end
`,
      'shaders/fullscreen.vert': '#version 300 es\nvoid main() {}',
      'shaders/effect.frag': '#version 300 es\nvoid main() {}',
    }

    try {
      await runtime.compile(files['main.lua'], files)
      const graph = await runtime.buildGraph({
        progress: 0,
        width: 4,
        height: 4,
        frame: 0,
        fps: 30,
        params: {},
      })
      const outputPass = graph.passes.find((pass) => pass.id === 'output')
      expect(outputPass?.reads).toContain('aux')
    } finally {
      await runtime.close()
    }
  })

  it('reports a missing setup function', async () => {
    const runtime = createRuntime()
    try {
      await expect(
        runtime.compile('function render(ctx, state) end', {
          'main.lua': 'function render(ctx, state) end',
        }),
      ).rejects.toThrow(/setup/)
    } finally {
      await runtime.close()
    }
  })

  it('keeps Lua modules inside the effect package', async () => {
    const runtime = createRuntime()
    try {
      await expect(
        runtime.compile('local x = require("../outside")', {
          'main.lua': 'local x = require("../outside")',
        }),
      ).rejects.toThrow(/inside the effect package/)
    } finally {
      await runtime.close()
    }
  })

  it('reports a Lua module missing from the declared file manifest', async () => {
    const runtime = createRuntime()
    const files = {
      'main.lua': `local lib = require("lib.animation")

function setup()
  return {}
end

function render(ctx, state)
end
`,
      'lib/animation.lua': 'return {}\n',
    }

    try {
      await expect(
        runtime.compile(files['main.lua'], files, { declaredFiles: ['main.lua'] }),
      ).rejects.toThrow(/Lua 模块未在 config\.json files 中声明: lib\/animation\.lua/)
    } finally {
      await runtime.close()
    }
  })

  it('reports a Shader missing from the declared file manifest', async () => {
    const runtime = createRuntime()
    const files = {
      'main.lua': `local rg = require("render_graph")

rg.program("effect", {
  vertex = "shaders/fullscreen.vert",
  fragment = "shaders/effect.frag"
})

function setup()
  return {}
end

function render(ctx, state)
end
`,
      'shaders/fullscreen.vert': '#version 300 es\nvoid main() {}',
      'shaders/effect.frag': '#version 300 es\nvoid main() {}',
    }

    try {
      await expect(
        runtime.compile(files['main.lua'], files, { declaredFiles: ['main.lua'] }),
      ).rejects.toThrow(/Shader 文件未在 config\.json files 中声明: shaders\/fullscreen\.vert/)
    } finally {
      await runtime.close()
    }
  })
})

function createImageEffectFiles(): Record<string, string | Uint8Array> {
  return {
    'main.lua': `local rg = require("render_graph")

local imageA = rg.imageTexture("noiseA", {
  source = "assets/noise.png",
  minFilter = "nearest",
  magFilter = "nearest",
})
local imageB = rg.imageTexture("noiseB", { source = "assets/noise.png" })

local vertices = rg.vertexBuffer({
  data = { -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1 },
  type = "float32"
})

local quad = rg.mesh({
  vertexBuffers = { position = vertices },
  vertexCount = 6,
  attributes = { position = { components = 2, type = "float32" } }
})

rg.program("effect", {
  vertex = "shaders/fullscreen.vert",
  fragment = "shaders/effect.frag"
})

local output = rg.outputTarget()
output:addDrawCell("effect", {
  mesh = quad,
  program = "effect",
  textures = { u_image = imageA }
})

function setup()
  return {}
end

function render(ctx, state)
end
`,
    'shaders/fullscreen.vert': '#version 300 es\nvoid main() {}',
    'shaders/effect.frag': '#version 300 es\nvoid main() {}',
    'assets/noise.png': new Uint8Array([137, 80, 78, 71]),
  }
}

function mockObjectUrls() {
  let counter = 0
  const created: string[] = []
  const revoked: string[] = []
  const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:effect-image-${++counter}`
    created.push(url)
    return url
  })
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    revoked.push(String(url))
  })
  return {
    created,
    revoked,
    restore: () => {
      create.mockRestore()
      revoke.mockRestore()
    },
  }
}

describe('custom effect Lua image textures', () => {
  it('resolves declared package images to one stable Blob URL per path', async () => {
    const urls = mockObjectUrls()
    const runtime = createRuntime()
    try {
      const files = createImageEffectFiles()
      await runtime.compile(files['main.lua'] as string, files, {
        declaredFiles: Object.keys(files),
      })
      const graph = await runtime.buildGraph({
        progress: 0,
        width: 4,
        height: 4,
        frame: 0,
        fps: 30,
        params: {},
      })

      const sourceA = graph.resources.get('noiseA')?.descriptor.source
      const sourceB = graph.resources.get('noiseB')?.descriptor.source
      expect(sourceA).toMatch(/^blob:/)
      expect(sourceB).toBe(sourceA)
      expect(urls.created).toHaveLength(1)
    } finally {
      await runtime.close()
      urls.restore()
    }
  })

  it('rejects data URLs for image textures', async () => {
    const runtime = createRuntime()
    const source = `local rg = require("render_graph")

rg.imageTexture("bad", { source = "data:image/png;base64,AAAA" })

function setup()
  return {}
end

function render(ctx, state)
end
`
    try {
      await expect(runtime.compile(source, { 'main.lua': source })).rejects.toThrow(
        /效果图片只支持包内图片生成的 Blob URL/,
      )
    } finally {
      await runtime.close()
    }
  })

  it('rejects text files as image textures', async () => {
    const runtime = createRuntime()
    const files = {
      'main.lua': `local rg = require("render_graph")

rg.imageTexture("bad", { source = "shaders/effect.frag" })

function setup()
  return {}
end

function render(ctx, state)
end
`,
      'shaders/effect.frag': '#version 300 es\nvoid main() {}',
    }
    try {
      await expect(
        runtime.compile(files['main.lua'], files, {
          declaredFiles: Object.keys(files),
        }),
      ).rejects.toThrow(/图片资源必须是包内二进制文件/)
    } finally {
      await runtime.close()
    }
  })

  it('revokes Blob URLs on close and before recompiling', async () => {
    const urls = mockObjectUrls()
    const runtime = createRuntime()
    try {
      const files = createImageEffectFiles()
      const entry = files['main.lua'] as string
      await runtime.compile(entry, files, { declaredFiles: Object.keys(files) })
      const firstUrl = urls.created[0]
      expect(firstUrl).toBeTruthy()

      await runtime.compile(entry, files, { declaredFiles: Object.keys(files) })
      expect(urls.revoked).toContain(firstUrl)

      const secondUrl = urls.created[1]
      expect(secondUrl).not.toBe(firstUrl)
      await runtime.close()
      expect(urls.revoked).toContain(secondUrl)
    } finally {
      await runtime.close()
      urls.restore()
    }
  })
  it('reports the Lua entry path and line number', async () => {
    const runtime = createRuntime()
    const source = `local rg = require("render_graph")

function setup()
  return {}
end

function render(ctx, state)
  error("boom")
end
`
    try {
      await runtime.compile(
        source,
        { 'main.lua': source },
        {
          declaredFiles: ['main.lua'],
          entryPath: 'main.lua',
        },
      )
      await expect(
        runtime.buildGraph({
          progress: 0,
          width: 4,
          height: 4,
          frame: 0,
          fps: 30,
          params: {},
        }),
      ).rejects.toThrow(/main\.lua:8/)
    } finally {
      await runtime.close()
    }
  })

  it('records shader paths and accepts sampled depth references', async () => {
    const runtime = createRuntime()
    const source = `local rg = require("render_graph")

rg.renderTarget("scene", {
  width = 4,
  height = 4,
  format = "rgba8",
  depth = { format = "depth24", sampled = true }
})

local vertices = rg.vertexBuffer({
  data = { -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1 },
  type = "float32"
})
local quad = rg.mesh({
  vertexBuffers = { position = vertices },
  vertexCount = 6,
  attributes = { position = { components = 2, type = "float32" } }
})
rg.program("p", {
  vertex = "shaders/fullscreen.vert",
  fragment = "shaders/effect.frag"
})

local output = rg.outputTarget()
output:addDrawCell("out", {
  mesh = quad,
  program = "p",
  textures = { u_depth = { id = "scene", depth = true } }
})

function setup() return {} end
function render(ctx, state) end
`
    const files = {
      'main.lua': source,
      'shaders/fullscreen.vert': '#version 300 es\nvoid main() {}',
      'shaders/effect.frag': '#version 300 es\nvoid main() {}',
    }
    try {
      await runtime.compile(source, files, {
        declaredFiles: Object.keys(files),
        entryPath: 'main.lua',
      })
      const graph = await runtime.buildGraph({
        progress: 0,
        width: 4,
        height: 4,
        frame: 0,
        fps: 30,
        params: {},
      })

      expect(graph.materials.get('p')).toMatchObject({
        vertexPath: 'shaders/fullscreen.vert',
        fragmentPath: 'shaders/effect.frag',
      })
      const draw = graph.passes
        .find((pass) => pass.id === 'output')
        ?.commands.find((command) => command.type === 'mesh')
      if (!draw || draw.type !== 'mesh') throw new Error('missing mesh command')
      expect(draw.uniforms?.u_depth).toEqual({
        type: 'sampler2D',
        value: { name: 'scene', offset: 0, depth: true },
      })
    } finally {
      await runtime.close()
    }
  })

  it('rejects remote font sources instead of fetching them', async () => {
    const loadFont = vi.fn(async () => defaultFont)
    const runtime = new LuaRenderRuntime({ wasmUrl, loadFont })
    const source = `local rg = require("render_graph")

rg.font("remote", { family = "Remote", source = "https://cdn.example.com/font.otf" })

function setup()
  return {}
end

function render(ctx, state)
end
`
    try {
      await expect(runtime.compile(source, { 'main.lua': source })).rejects.toThrow(
        /只支持与页面同源的地址/,
      )
      expect(loadFont).not.toHaveBeenCalled()
    } finally {
      await runtime.close()
    }
  })

  it('keeps runtime-owned font sources usable', async () => {
    const runtime = createRuntime()
    const source = `local rg = require("render_graph")

rg.font("inline", { family = "Inline", source = "data:font/otf;base64,AAAA" })

function setup()
  return {}
end

function render(ctx, state)
end
`
    try {
      await expect(runtime.compile(source, { 'main.lua': source })).resolves.toBeUndefined()
    } finally {
      await runtime.close()
    }
  })

  it('rejects resources created inside render()', async () => {
    const runtime = createRuntime()
    const source = `local rg = require("render_graph")

local output = rg.outputTarget()

function setup()
  return {}
end

function render(ctx, state)
  rg.vertexBuffer({ data = { 0, 0 }, type = "float32" })
end
`
    try {
      await runtime.compile(source, { 'main.lua': source })
      await expect(
        runtime.buildGraph({ progress: 0, width: 4, height: 4, frame: 0, fps: 30, params: {} }),
      ).rejects.toThrow(/必须在 setup\(\) 之前创建/)
    } finally {
      await runtime.close()
    }
  })

  it('still updates existing handles inside render()', async () => {
    const runtime = createRuntime()
    const source = `local rg = require("render_graph")

local output = rg.outputTarget()
local font = rg.font("ui", {})
local title = output:addTextCell("title", { font = font, text = "A" })

function setup()
  return {}
end

function render(ctx, state)
  title:setText("B")
  title:setPosition({ 4, 4 })
end
`
    try {
      await runtime.compile(source, { 'main.lua': source })
      const graph = await runtime.buildGraph({
        progress: 0,
        width: 8,
        height: 8,
        frame: 1,
        fps: 30,
        params: {},
      })
      const layout = [...graph.resources.values()].find(
        (resource) => resource.kind === 'text-layout',
      )
      expect(layout?.kind).toBe('text-layout')
      expect(layout && layout.kind === 'text-layout' ? layout.text : undefined).toBe('B')
    } finally {
      await runtime.close()
    }
  })
})

import { computeCustomEffectTiming } from '@/core/custom-effects/timing'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { LuaRenderRuntime } from '@/core/custom-effects/runtime/lua/LuaRenderRuntime'
import {
  CUSTOM_EFFECT_PRESETS,
  createCustomEffectPresetBinaryAssets,
  createCustomEffectPresetFiles,
  createCustomEffectPresetImageAssets,
  DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
} from '@/core/custom-effects/templates'
import { getCustomEffectSlotParamKeys } from '@/core/custom-effects/textureSlots'

function timingAt(frame: number) {
  return computeCustomEffectTiming({ timelineStartTime: 0, timelineEndTime: 31 }, frame, 30)
}

const wasmUrl = fileURLToPath(new URL('../node_modules/wasmoon/dist/glue.wasm', import.meta.url))
const defaultFont = readFileSync(new URL('../public/fonts/NotoSansSC-Regular.otf', import.meta.url))

function createRuntime(): LuaRenderRuntime {
  return new LuaRenderRuntime({ wasmUrl, loadFont: async () => defaultFont })
}

const presetIds = CUSTOM_EFFECT_PRESETS.map((preset) => preset.id)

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
        await runtime.compile(files['main.lua'] as string, files, {
          externalTextures: getCustomEffectSlotParamKeys(preset.effectParams),
        })
        const graph = await runtime.buildGraph({
          timing: timingAt(15),
          width: 320,
          height: 180,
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

  it('exposes all seven timing fields to Lua on seeks, boundary previews and single frames', async () => {
    const runtime = createRuntime()
    const source = `local rg = require("render_graph")
local output = rg.outputTarget()
local font = rg.font("ui", { family = "Noto Sans SC" })
local label = output:addTextCell("label", { font = font, text = "t", size = 16 })
function setup() return {} end
function render(ctx, state)
  assert(ctx.timelineFrame == ctx.params.expected)
  assert(ctx.frame == ctx.timelineFrame - 90)
  assert(ctx.durationFrames == ctx.params.length and ctx.fps == 30)
  assert(ctx.time == ctx.frame / 30 and ctx.duration == ctx.durationFrames / 30)
  assert(ctx.progress == (ctx.durationFrames == 1 and 1 or ctx.frame / (ctx.durationFrames - 1)))
end`
    try {
      await runtime.compile(source, { 'main.lua': source })
      for (const [frame, length] of [
        [135, 90],
        [180, 90],
        [90, 90],
        [90, 1],
      ] as const) {
        const timing = computeCustomEffectTiming(
          { timelineStartTime: 90, timelineEndTime: 90 + length },
          frame,
          30,
        )
        await runtime.buildGraph({
          timing,
          width: 64,
          height: 64,
          params: { expected: Math.min(frame, 89 + length), length },
        })
      }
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
        timing: timingAt(15),
        width: 320,
        height: 180,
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

  it('exposes effect params and package assets as Lua uniforms', async () => {
    const preset = CUSTOM_EFFECT_PRESETS[0]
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
      await runtime.compile(files['main.lua'], files)
      const graph = await runtime.buildGraph({
        timing: timingAt(15),
        width: 320,
        height: 180,
        params: { intensity: 0.5, angle: 90, lutMix: 0.25 },
      })

      const draw = graph.passes
        .flatMap((pass) => pass.commands)
        .find((command) => command.type === 'mesh')
      if (!draw || draw.type !== 'mesh') throw new Error('missing mesh command')

      expect(draw.uniforms?.u_intensity).toEqual({ type: 'float', value: 0.5 })
      // 演示包不含 speed 参数，u_time 直接取 ctx.time（frame / fps）。
      expect(draw.uniforms?.u_time).toEqual({ type: 'float', value: 0.5 })
      expect(draw.uniforms?.u_angle).toEqual({ type: 'float', value: Math.PI / 2 })
      expect(draw.uniforms?.u_lut_mix).toEqual({ type: 'float', value: 0.25 })
      // .cube 资产的网格边长通过 lut.size 传给 shader。
      expect(draw.uniforms?.u_lut_size).toEqual({ type: 'float', value: 8 })
      expect(draw.uniforms?.u_pattern).toMatchObject({ type: 'sampler2D' })
      expect(draw.uniforms?.u_lut).toMatchObject({ type: 'sampler2D' })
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
        timing: timingAt(0),
        width: 4,
        height: 4,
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
        timing: timingAt(0),
        width: 4,
        height: 4,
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
          timing: timingAt(0),
          width: 4,
          height: 4,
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
        timing: timingAt(0),
        width: 4,
        height: 4,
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
        runtime.buildGraph({ timing: timingAt(0), width: 4, height: 4, params: {} }),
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
        timing: timingAt(1),
        width: 8,
        height: 8,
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

describe('texture slot external textures', () => {
  const slotFiles = (lua: string) => ({
    'main.lua': lua,
    'shaders/fullscreen.vert': DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    'shaders/effect.frag':
      '#version 300 es\nprecision highp float;\nout vec4 outColor;\nvoid main() { outColor = vec4(1.0); }\n',
  })

  const slotLua = `local rg = require("render_graph")

local vertices = rg.vertexBuffer({
  data = { -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1 },
  type = "float32"
})
local quad = rg.mesh({
  vertexBuffers = { position = vertices },
  vertexCount = 6,
  attributes = { position = { components = 2, type = "float32" } }
})
rg.program("slot", {
  vertex = "shaders/fullscreen.vert",
  fragment = "shaders/effect.frag"
})

local from = rg.externalTexture("from")
local mainInput = rg.externalTexture("MAIN_INPUT")
local output = rg.outputTarget()
local draw = output:addDrawCell("slot", {
  mesh = quad,
  program = "slot",
  textures = { u_from = from, u_main = mainInput }
})

function setup()
  return {}
end

function render(ctx, state)
  local slot = ctx.slots["from"]
  if slot ~= nil and slot.active then
    draw:setUniform("u_aspect", { type = "float", value = slot.width / slot.height })
  end
end
`

  it('allows declared texture parameters as external textures', async () => {
    const runtime = createRuntime()
    try {
      await runtime.compile(slotLua, slotFiles(slotLua), {
        externalTextures: getCustomEffectSlotParamKeys({
          from: { type: 'texture' },
        }),
      })
      const graph = await runtime.buildGraph({
        timing: timingAt(15),
        width: 320,
        height: 180,
        params: {},
        slots: {
          from: { assigned: true, active: true, width: 640, height: 360 },
        },
      })

      expect(graph.resources.get('from')?.kind).toBe('external-texture')
      expect(graph.resources.get('MAIN_INPUT')?.kind).toBe('external-texture')
      const draw = graph.passes.flatMap((pass) => pass.commands).find((c) => c.type === 'mesh')
      if (!draw || draw.type !== 'mesh') throw new Error('missing mesh command')
      expect(draw.uniforms?.u_aspect).toEqual({ type: 'float', value: 640 / 360 })
    } finally {
      await runtime.close()
    }
  })

  it('rejects undeclared external texture names and lists what is available', async () => {
    const runtime = createRuntime()
    const typo = slotLua.replace('externalTexture("from")', 'externalTexture("fromm")')
    try {
      await expect(
        runtime.compile(typo, slotFiles(typo), {
          externalTextures: ['from'],
        }),
      ).rejects.toThrow(/externalTexture\("fromm"\) 未声明；可用：MAIN_INPUT、from/)
    } finally {
      await runtime.close()
    }
  })
})

it('provides native Lua track tables, isolated samples, integer validation and frame-local methods', async () => {
  const runtime = createRuntime()
  const source = `local rg = require("render_graph")
local output = rg.outputTarget()
local font = rg.font("ui", { family = "Noto Sans SC" })
local label = output:addTextCell("label", { font = font, text = "t", size = 16 })
local stale
function setup() return {} end
function render(ctx, state)
  assert(type(ctx.subjectTracks) == 'table')
  if stale then assert(not pcall(function() stale:sample(0) end)) end
  local t = ctx.subjectTracks.target
  if not t then assert(next(ctx.subjectTracks) == nil) return end
  assert(type(t) == 'table' and t.assigned and t.active and t.u == 0.75)
  local prev = t:sample(-1)
  assert(prev.active and prev.u == 0.14)
  prev.u = 10
  assert(t:sampleAt(14).u == 0.14 and t:sample(1).u == 0.16)
  assert(not pcall(function() t:sample(0.5) end))
  assert(not pcall(function() t:sampleAt(1.25) end))
  stale = t
end`
  try {
    await runtime.compile(source, { 'main.lua': source })
    const point = {
      assigned: true,
      active: true,
      u: 0.75,
      v: 0.4,
      width: 12,
      height: 12,
      rotation: 0,
    } as const
    const opts = { timing: timingAt(15), width: 320, height: 180, params: {} }
    const tracks = {
      current: { target: point },
      sampleAt: vi.fn((key: string, frame: number) => {
        if (!Number.isSafeInteger(frame)) throw Error('invalid frame')
        return { ...point, u: frame / 100 }
      }),
    }
    await runtime.buildGraph({ ...opts, subjectTracks: tracks })
    await runtime.buildGraph(opts)
    expect(tracks.sampleAt).toHaveBeenCalledWith('target', 14)
  } finally {
    await runtime.close()
  }
})

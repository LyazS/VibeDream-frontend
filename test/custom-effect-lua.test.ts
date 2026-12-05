import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LuaRenderRuntime } from '@/core/custom-effects/runtime/lua/LuaRenderRuntime'
import {
  CUSTOM_EFFECT_PRESETS,
  createCustomEffectPresetFiles,
} from '@/core/custom-effects/templates'

const wasmUrl = fileURLToPath(new URL('../node_modules/wasmoon/dist/glue.wasm', import.meta.url))

function createRuntime(): LuaRenderRuntime {
  return new LuaRenderRuntime({ wasmUrl })
}

describe('custom effect Lua runtime', () => {
  it.each(CUSTOM_EFFECT_PRESETS.map((preset) => preset.id))(
    'runs setup and render for preset %s and builds a MAIN_INPUT graph',
    async (presetId) => {
      const preset = CUSTOM_EFFECT_PRESETS.find((candidate) => candidate.id === presetId)!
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
})

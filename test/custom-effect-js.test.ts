import { computeCustomEffectTiming } from '@/core/custom-effects/timing'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { JsRenderRuntime } from '@/core/custom-effects/runtime/js/JsRenderRuntime'
import {
  CUSTOM_EFFECT_PRESETS,
  createCustomEffectPresetBinaryAssets,
  createCustomEffectPresetFiles,
  createCustomEffectPresetImageAssets,
  DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
  getCustomEffectPreset,
} from '@/core/custom-effects/templates'
import { getCustomEffectSlotParamKeys } from '@/core/custom-effects/textureSlots'

function timingAt(frame: number) {
  return computeCustomEffectTiming({ timelineStartTime: 0, timelineEndTime: 31 }, frame, 30)
}

const defaultFont = readFileSync(new URL('../public/fonts/NotoSansSC-Regular.otf', import.meta.url))

function createRuntime(): JsRenderRuntime {
  return new JsRenderRuntime({ loadFont: async () => defaultFont })
}

async function compilePreset(runtime: JsRenderRuntime, presetId: string) {
  const preset = getCustomEffectPreset(presetId)!
  const files: Record<string, string | Uint8Array> = createCustomEffectPresetFiles(preset)
  for (const asset of [
    ...createCustomEffectPresetImageAssets(preset),
    ...createCustomEffectPresetBinaryAssets(preset),
  ]) {
    files[asset.path] = asset.bytes
  }
  await runtime.compile(preset.mainJs, files, {
    externalTextures: getCustomEffectSlotParamKeys(preset.effectParams),
  })
}

const presetIds = CUSTOM_EFFECT_PRESETS.map((preset) => preset.id)

describe('custom effect JavaScript runtime', () => {
  it.each(presetIds)(
    'runs setup and render for preset %s and builds a MAIN_INPUT graph',
    async (presetId) => {
      const runtime = createRuntime()

      try {
        await compilePreset(runtime, presetId)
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
        runtime.close()
      }
    },
  )

  it('exposes all seven timing fields to JavaScript on seeks, boundary previews and single frames', async () => {
    const runtime = createRuntime()
    const source = `export function setup() {
  rg.outputTarget()
}
export function render(ctx, state) {
  if (ctx.timelineFrame !== ctx.params.expected ||
      ctx.frame !== ctx.timelineFrame - 90 ||
      ctx.durationFrames !== ctx.params.length || ctx.fps !== 30 ||
      ctx.time !== ctx.frame / 30 || ctx.duration !== ctx.durationFrames / 30 ||
      ctx.progress !== (ctx.durationFrames === 1 ? 1 : ctx.frame / (ctx.durationFrames - 1))) {
    throw Error("incorrect timing")
  }
}
`
    try {
      await runtime.compile(source, { 'main.js': source })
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
      runtime.close()
    }
  })

  it('builds text and glyph-run commands from the JavaScript SDK', async () => {
    const runtime = createRuntime()
    const files = {
      'main.js': `export function setup() {
  const output = rg.outputTarget()
  const font = rg.font("ui", { family: "Noto Sans SC" })
  const title = output.addTextCell("label", {
    font, text: "hello", size: 32, position: [10, 20], color: [1, 1, 1, 1]
  })
  const glyphs = output.addGlyphRun("glyph", { font, text: "AB", size: 40 })
  return { title, glyphs }
}
export function render(ctx, state) {
  state.title.setText("frame " + ctx.frame)
  state.glyphs.setGlyph(0, { position: [20, 30], reveal: ctx.progress })
}
`,
    }

    try {
      await runtime.compile(files['main.js'], files)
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
      runtime.close()
    }
  })

  it('rejects SVG sources that are not declared in config.files', async () => {
    const runtime = createRuntime()
    const files = {
      'main.js': `export function setup() {
  rg.svg("icon", { source: "assets/icon.svg" })
}
export function render(ctx, state) {}
`,
      'assets/icon.svg': new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    }

    try {
      await expect(
        runtime.compile(files['main.js'], files, {
          declaredFiles: ['main.js'],
        }),
      ).rejects.toThrow(/未在 config\.json files 中声明/)
    } finally {
      runtime.close()
    }
  })

  it('exposes effect params and package assets as JavaScript uniforms', async () => {
    const runtime = createRuntime()
    try {
      await compilePreset(runtime, 'parameter-demo')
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
      runtime.close()
    }
  })

  it('keeps a parameter-heavy instance working through 1,000 frames and repeated seeks', async () => {
    const runtime = createRuntime()
    try {
      await compilePreset(runtime, 'parameter-demo')
      for (let i = 0; i < 1000; i++) {
        const timing = timingAt((i * 7) % 31)
        const graph = await runtime.buildGraph({ timing, width: 640, height: 360, params: {} })
        const draw = graph.passes[0].commands[0]
        if (draw.type !== 'mesh') throw new Error('missing draw command')
        expect(draw.uniforms?.u_progress?.value).toBe(timing.progress)
      }
    } finally {
      runtime.close()
    }
  })

  it('registers sampler uniforms set after draw cell creation as dependencies', async () => {
    const runtime = createRuntime()
    const files = {
      'main.js': `export function setup() {
  rg.renderTarget("aux", { width: 4, height: 4, format: "rgba8" })
  const vertices = rg.vertexBuffer({
    data: [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1],
    type: "float32"
  })
  const quad = rg.mesh({
    vertexBuffers: { position: vertices },
    vertexCount: 6,
    attributes: { position: { components: 2, type: "float32" } }
  })
  rg.program("p", { vertex: "shaders/fullscreen.vert", fragment: "shaders/effect.frag" })
  return { cell: rg.outputTarget().addDrawCell("out", { mesh: quad, program: "p" }) }
}
export function render(ctx, state) {
  state.cell.setUniform("u_aux", { type: "sampler2D", value: "aux" })
}
`,
      'shaders/fullscreen.vert': '#version 300 es\nvoid main() {}',
      'shaders/effect.frag': '#version 300 es\nvoid main() {}',
    }

    try {
      await runtime.compile(files['main.js'], files)
      const graph = await runtime.buildGraph({
        timing: timingAt(0),
        width: 4,
        height: 4,
        params: {},
      })
      const outputPass = graph.passes.find((pass) => pass.id === 'output')
      expect(outputPass?.reads).toContain('aux')
    } finally {
      runtime.close()
    }
  })

  it('reports a missing setup function', async () => {
    const runtime = createRuntime()
    try {
      await expect(
        runtime.compile('export function render(ctx, state) {}', {
          'main.js': 'export function render(ctx, state) {}',
        }),
      ).rejects.toThrow(/setup/)
    } finally {
      runtime.close()
    }
  })

  it('keeps JavaScript modules inside the effect package', async () => {
    const runtime = createRuntime()
    try {
      await expect(
        runtime.compile('import "../outside.js"', {
          'main.js': 'import "../outside.js"',
        }),
      ).rejects.toThrow(/静态导入/)
    } finally {
      runtime.close()
    }
  })

  it('reports a JavaScript module missing from the declared file manifest', async () => {
    const runtime = createRuntime()
    const files = {
      'main.js': `import "./lib/animation.js"
export function setup() {
  rg.outputTarget()
}
export function render(ctx, state) {}
`,
      'lib/animation.js': 'export const value = 42\n',
    }

    try {
      await expect(
        runtime.compile(files['main.js'], files, { declaredFiles: ['main.js'] }),
      ).rejects.toThrow(/JavaScript 模块未在 config\.json files 中声明: lib\/animation\.js/)
    } finally {
      runtime.close()
    }
  })

  it('reports a Shader missing from the declared file manifest', async () => {
    const runtime = createRuntime()
    const files = {
      'main.js': `export function setup() {
  rg.program("p", { vertex: "shaders/fullscreen.vert", fragment: "shaders/effect.frag" })

}
export function render(ctx, state) {}
`,
      'shaders/fullscreen.vert': '#version 300 es\nvoid main() {}',
      'shaders/effect.frag': '#version 300 es\nvoid main() {}',
    }

    try {
      await expect(
        runtime.compile(files['main.js'], files, { declaredFiles: ['main.js'] }),
      ).rejects.toThrow(/Shader 文件未在 config\.json files 中声明: shaders\/fullscreen\.vert/)
    } finally {
      runtime.close()
    }
  })
})

function createImageEffectFiles(): Record<string, string | Uint8Array> {
  return {
    'main.js': `export function setup() {
  const imageA = rg.imageTexture("noiseA", {
    source: "assets/noise.png", minFilter: "nearest", magFilter: "nearest"
  })
  rg.imageTexture("noiseB", { source: "assets/noise.png" })
  const vertices = rg.vertexBuffer({
    data: [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1],
    type: "float32"
  })
  const quad = rg.mesh({
    vertexBuffers: { position: vertices },
    vertexCount: 6,
    attributes: { position: { components: 2, type: "float32" } }
  })
  rg.program("p", { vertex: "shaders/fullscreen.vert", fragment: "shaders/effect.frag" })
  rg.outputTarget().addDrawCell("effect", {
    mesh: quad, program: "p", textures: { u_image: imageA }
  })
}
export function render(ctx, state) {}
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

describe('custom effect JavaScript image textures', () => {
  it('resolves declared package images to one stable Blob URL per path', async () => {
    const urls = mockObjectUrls()
    const runtime = createRuntime()
    try {
      const files = createImageEffectFiles()
      await runtime.compile(files['main.js'] as string, files, {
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
      runtime.close()
      urls.restore()
    }
  })

  it('rejects data URLs for image textures', async () => {
    const runtime = createRuntime()
    const source = `export function setup() {
  rg.imageTexture("bad", { source: "data:image/png;base64,AAAA" })
}
export function render(ctx, state) {}
`
    try {
      await expect(runtime.compile(source, { 'main.js': source })).rejects.toThrow(
        /效果图片只支持包内图片生成的 Blob URL/,
      )
    } finally {
      runtime.close()
    }
  })

  it('rejects text files as image textures', async () => {
    const runtime = createRuntime()
    const files = {
      'main.js': `export function setup() {
  rg.imageTexture("bad", { source: "shaders/effect.frag" })
}
export function render(ctx, state) {}
`,
      'shaders/effect.frag': '#version 300 es\nvoid main() {}',
    }
    try {
      await expect(
        runtime.compile(files['main.js'], files, {
          declaredFiles: Object.keys(files),
        }),
      ).rejects.toThrow(/图片资源必须是包内二进制文件/)
    } finally {
      runtime.close()
    }
  })

  it('revokes Blob URLs on close and before recompiling', async () => {
    const urls = mockObjectUrls()
    const runtime = createRuntime()
    try {
      const files = createImageEffectFiles()
      const entry = files['main.js'] as string
      await runtime.compile(entry, files, { declaredFiles: Object.keys(files) })
      const firstUrl = urls.created[0]
      expect(firstUrl).toBeTruthy()

      await runtime.compile(entry, files, { declaredFiles: Object.keys(files) })
      expect(urls.revoked).toContain(firstUrl)

      const secondUrl = urls.created[1]
      expect(secondUrl).not.toBe(firstUrl)
      runtime.close()
      expect(urls.revoked).toContain(secondUrl)
    } finally {
      runtime.close()
      urls.restore()
    }
  })
  it('reports the JavaScript entry path and line number', async () => {
    const runtime = createRuntime()
    const source = `export function setup() {
  rg.outputTarget()
}
export function render(ctx, state) {
  throw Error("boom")
}
`
    try {
      await runtime.compile(
        source,
        { 'main.js': source },
        {
          declaredFiles: ['main.js'],
          entryPath: 'main.js',
        },
      )
      await expect(
        runtime.buildGraph({
          timing: timingAt(0),
          width: 4,
          height: 4,
          params: {},
        }),
      ).rejects.toThrow(/main\.js:5:/)
    } finally {
      runtime.close()
    }
  })

  it('records shader paths and accepts sampled depth references', async () => {
    const runtime = createRuntime()
    const source = `export function setup() {
  rg.renderTarget("scene", {
    width: 4, height: 4, format: "rgba8", depth: { format: "depth24", sampled: true }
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
  rg.program("p", { vertex: "shaders/fullscreen.vert", fragment: "shaders/effect.frag" })
  rg.outputTarget().addDrawCell("out", {
    mesh: quad, program: "p", textures: { u_depth: { name: "scene", depth: true } }
  })
}
export function render(ctx, state) {}
`
    const files = {
      'main.js': source,
      'shaders/fullscreen.vert': '#version 300 es\nvoid main() {}',
      'shaders/effect.frag': '#version 300 es\nvoid main() {}',
    }
    try {
      await runtime.compile(source, files, {
        declaredFiles: Object.keys(files),
        entryPath: 'main.js',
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
      runtime.close()
    }
  })

  it('rejects remote font sources instead of fetching them', async () => {
    const loadFont = vi.fn(async () => defaultFont)
    const runtime = new JsRenderRuntime({ loadFont })
    const source = `export function setup() {
  rg.font("remote", { family: "Remote", source: "https://cdn.example.com/font.otf" })
}
export function render(ctx, state) {}
`
    try {
      await expect(runtime.compile(source, { 'main.js': source })).rejects.toThrow(/未在 config/)
      expect(loadFont).not.toHaveBeenCalled()
    } finally {
      runtime.close()
    }
  })

  it('accepts declared binary font sources', async () => {
    const runtime = createRuntime()
    const source = `export function setup() {
  rg.outputTarget()
  rg.font("inline", { family: "Inline", source: "assets/font.otf" })
}
export function render(ctx, state) {}
`
    try {
      await expect(
        runtime.compile(source, { 'main.js': source, 'assets/font.otf': defaultFont }),
      ).resolves.toBeUndefined()
    } finally {
      runtime.close()
    }
  })

  it('rejects resources created inside render()', async () => {
    const runtime = createRuntime()
    const source = `export function setup() {
  rg.outputTarget()
}
export function render(ctx, state) {
  rg.vertexBuffer({ data: [0, 0], type: "float32" })
}
`
    try {
      await runtime.compile(source, { 'main.js': source })
      await expect(
        runtime.buildGraph({ timing: timingAt(0), width: 4, height: 4, params: {} }),
      ).rejects.toThrow(/必须在 setup\(\) 中调用/)
    } finally {
      runtime.close()
    }
  })

  it('still updates existing handles inside render()', async () => {
    const runtime = createRuntime()
    const source = `export function setup() {
  const font = rg.font("ui")
  return { title: rg.outputTarget().addTextCell("title", { font, text: "A" }) }
}
export function render(ctx, state) {
  state.title.setText("B")
}
`
    try {
      await runtime.compile(source, { 'main.js': source })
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
      runtime.close()
    }
  })
})

describe('texture slot external textures', () => {
  const slotFiles = (source: string) => ({
    'main.js': source,
    'shaders/fullscreen.vert': DEFAULT_CUSTOM_EFFECT_FULLSCREEN_VERTEX,
    'shaders/effect.frag':
      '#version 300 es\nprecision highp float;\nout vec4 outColor;\nvoid main() { outColor = vec4(1.0); }\n',
  })

  const slotJs = `export function setup() {
  const vertices = rg.vertexBuffer({
    data: [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1],
    type: "float32"
  })
  const quad = rg.mesh({
    vertexBuffers: { position: vertices },
    vertexCount: 6,
    attributes: { position: { components: 2, type: "float32" } }
  })
  rg.program("p", { vertex: "shaders/fullscreen.vert", fragment: "shaders/effect.frag" })
  const from = rg.externalTexture("from")
  const mainInput = rg.externalTexture("MAIN_INPUT")
  const draw = rg.outputTarget().addDrawCell("slot", {
    mesh: quad, program: "p", textures: { u_from: from, u_main: mainInput }
  })
  return { draw }
}
export function render(ctx, state) {
  const slot = ctx.slots.from
  if (slot?.active) state.draw.setUniform("u_aspect", { type: "float", value: slot.width / slot.height })
}
`

  it('allows declared texture parameters as external textures', async () => {
    const runtime = createRuntime()
    try {
      await runtime.compile(slotJs, slotFiles(slotJs), {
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
      runtime.close()
    }
  })

  it('rejects undeclared external texture names and lists what is available', async () => {
    const runtime = createRuntime()
    const typo = slotJs.replace('externalTexture("from")', 'externalTexture("fromm")')
    try {
      await expect(
        runtime.compile(typo, slotFiles(typo), {
          externalTextures: ['from'],
        }),
      ).rejects.toThrow(/externalTexture\("fromm"\) 未声明；可用：MAIN_INPUT、from/)
    } finally {
      runtime.close()
    }
  })
})

describe('QuickJS module and callback contract', () => {
  const frame = { timing: timingAt(0), width: 64, height: 32, params: {} }
  const idle = 'export function setup(){rg.outputTarget()} export function render(){}'

  it('reads package JSON once in setup, keeps plain data and refreshes on recompile', async () => {
    const source = `
      export function setup() {
        rg.outputTarget()
        const points = rg.loadJSON('data/points.json')
        if (!Array.isArray(points) || points[0].id !== 'a' || points[1] !== null) throw Error('bad data')
        return {points}
      }
      export function render(ctx, state) {
        if ('subjectTracks' in ctx) throw Error('unexpected binding')
        if (state.points[0].box[0]++ !== ctx.params.expected) throw Error('wrong state')
      }`
    const runtime = createRuntime()
    const files = { 'data/points.json': '[{"id":"a","box":[4,2]},null]' }
    try {
      await runtime.compile(source, files)
      files['data/points.json'] = '[{"id":"a","box":[12,3]},null]'
      for (const expected of [4, 5]) await runtime.buildGraph({ ...frame, params: { expected } })
      await runtime.compile(source, files)
      await runtime.buildGraph({ ...frame, params: { expected: 12 } })
    } finally {
      runtime.close()
    }
  })

  it.each([
    ['other.json', /未在 config.json/],
    ['../data.json', /不能包含/],
    ['/data.json', /相对路径/],
    ['config.json', /数据文件/],
    ['main.js', /数据文件/],
    ['bad.json', /bad.json/],
    ['binary.json', /不是文本/],
  ] as const)('rejects invalid JSON resource %s in setup', async (path, error) => {
    const runtime = createRuntime()
    try {
      await expect(
        runtime.compile(
          `export function setup(){rg.outputTarget();rg.loadJSON('${path}')} export function render(){}`,
          { 'other.json': '[]', 'bad.json': '{', 'binary.json': new Uint8Array(2) },
          { declaredFiles: ['main.js', 'bad.json', 'binary.json'] },
        ),
      ).rejects.toThrow(error)
    } finally {
      runtime.close()
    }
  })

  it('does not allow JSON file access during render', async () => {
    const runtime = createRuntime()
    try {
      await runtime.compile(
        `export function setup(){rg.outputTarget()}
        export function render(){rg.loadJSON('a.json')}`,
        { 'a.json': '[]' },
      )
      await expect(runtime.buildGraph(frame)).rejects.toThrow(/loadJSON.*setup/)
    } finally {
      runtime.close()
    }
  })

  it('resolves static dependencies relative to their importer once and isolates instances and recompiles', async () => {
    const source = `import { next } from './lib/index.js'
      import { next as same } from './lib/shared.js'
      export function setup() {
        if (same !== next || !Object.isFrozen(rg)) throw Error('shared module')
        rg.outputTarget()
        const state = { f: next, count: 0 }
        state.self = state
        return state
      }
      export function render(ctx, state) {
        if (state.self !== state || ++state.count !== state.f() || state.count !== ctx.params.expected)
          throw Error('shared state')
      }`
    const files = {
      'src/main.js': source,
      'src/lib/index.js': 'export { next } from "./shared.js"',
      'src/lib/shared.js': 'let count = 0; export function next(){ return ++count }',
      'unused.js': 'throw Error("unreachable")',
    }
    const a = createRuntime()
    const b = createRuntime()
    const compile = (runtime: JsRenderRuntime) =>
      runtime.compile(source, files, { entryPath: 'src/main.js' })
    const check = (runtime: JsRenderRuntime, expected: number) =>
      runtime.buildGraph({ ...frame, params: { expected } })
    try {
      await Promise.all([compile(a), compile(b)])
      await check(a, 1)
      await check(a, 2)
      await check(b, 1)
      await compile(a)
      await check(a, 1)
      await check(b, 2)
    } finally {
      a.close()
      b.close()
    }
  })

  it.each([
    ['import "pkg"', /静态导入/],
    ['import "./other"', /静态导入/],
    ['import "https://example.com/a.js"', /静态导入/],
    ['import "./../a.js"', /不能包含/],
    ['import "./a.js?query.js"', /相对路径/],
    ['import "./a.js"', /循环依赖/],
    ['export * from "./data.js"', /正文不是文本/],
    ['const lazy = () => import("./a.js")', /动态 import/],
    ['await 0', /顶层 await/],
    ['for await (const x of []) {}', /顶层 await/],
    ['rg.outputTarget()', /module.*setup/],
    ['Promise.resolve().then(() => 0)', /异步作业/],
    ['throw new Error("module failed")', /module.*main.js:1.*module failed/],
  ] as const)('rejects %s', async (prefix, reason) => {
    const runtime = createRuntime()
    try {
      await expect(
        runtime.compile(prefix + '\n' + idle, {
          'a.js': 'import "./main.js"',
          'data.js': new Uint8Array(),
        }),
      ).rejects.toThrow(reason)
    } finally {
      runtime.close()
    }
  })

  it('refuses a stale entry source when the snapshot has changed', async () => {
    const runtime = createRuntime()
    await expect(runtime.compile(idle, { 'main.js': 'changed' })).rejects.toThrow(/快照/)
  })

  it('reports the imported filename and line for syntax and callback errors', async () => {
    const runtime = createRuntime()
    const source = 'export { render } from "./lib.js"; export function setup(){ rg.outputTarget() }'
    try {
      await expect(runtime.compile(source, { 'lib.js': '\nexport function (' })).rejects.toThrow(
        /lib\.js:2:\d+/,
      )
      await runtime.compile(source, {
        'lib.js': 'export function render(){\nthrow Error("lib error")\n}',
      })
      await expect(runtime.buildGraph(frame)).rejects.toThrow(/render.*lib\.js:2:\d+.*lib error/)
    } finally {
      runtime.close()
    }
  })

  it.each([
    ['function setup(){} export function render(){}', /setup/],
    ['export function setup(){} export const render = 0', /render/],
    ['export async function setup(){} export function render(){}', /Promise/],
    [
      'export function setup(){rg.outputTarget()} export async function render(){}',
      /render.*Promise/,
    ],
    ['export function* setup(){} export function render(){}', /setup.*生成器/],
    ['export function setup(){return null} export function render(){}', /对象/],
    ['export function setup(){return Promise.reject(0)} export function render(){}', /Promise/],
    [
      'export function setup(){Promise.resolve().then(() => 1)} export function render(){}',
      /异步作业/,
    ],
  ] as const)('validates the exported interface of %s', async (source, reason) => {
    const runtime = createRuntime()
    try {
      await expect(runtime.compile(source, {})).rejects.toThrow(reason)
    } finally {
      runtime.close()
    }
  })

  it.each([
    ['return Promise.resolve(1)', /Promise/],
    ['return 1', /undefined/],
    ['Promise.resolve().then(() => {})', /异步作业/],
    ['Function("return import(\'./unused.js\')")()', /异步作业/],
    ['state.pass.clear([1,0,0,1])', /setup/],
    ['state.pass.setRaster({})', /setup/],
    ['ctx.params.intensity = 0', /render/],
    ['ctx.slots.from.active = false', /render/],
    ['while (true) {}', /interrupted|执行超时/],
  ] as const)('rejects invalid render operations: %s', async (body, reason) => {
    const runtime = createRuntime()
    const source = `export function setup(){ return {pass: rg.outputTarget()} }
       export function render(ctx, state){ ${body} }`
    try {
      await runtime.compile(source, { 'unused.js': 'throw Error("unused")' })
      await expect(
        runtime.buildGraph({
          ...frame,
          params: { intensity: 0.5 },
          slots: { from: { active: true, assigned: true, width: 1, height: 1 } },
        }),
      ).rejects.toThrow(reason)
    } finally {
      runtime.close()
    }
  })

  it('exposes only the rendering capability and immutable frame data', async () => {
    const runtime = createRuntime()
    const source = `export function setup() {
      for (const name of ['fs','save','options','timeline','print','help','state','effects','window','document','gl','fetch','require','process','setTimeout']) {
        if (name in globalThis) throw Error("unexpected global " + name)
      }
      const output = rg.outputTarget()
      if (!Object.isFrozen(output) || output !== rg.outputTarget()) throw Error("mutable pass")
    }
    export function render(ctx, state) {
      if (!Object.isFrozen(ctx) || !Object.isFrozen(ctx.params) || !Object.isFrozen(ctx.slots)) throw Error("mutable context")
      if (ctx.params.target !== undefined || ctx.params.amount !== 0 || ctx.params.flag !== false) throw Error("bad values")
      if (Object.keys(state).length) throw Error("unexpected state")
    }`
    try {
      await runtime.compile(source, {})
      await runtime.buildGraph({
        ...frame,
        params: { target: { clipId: 'secret' }, amount: 0, flag: false },
      })
    } finally {
      runtime.close()
    }
  })

  it.each([
    ['rg.mesh({vertexBuffers:{p: rg.indexBuffer({data:[0]})},vertexCount:1})', /vertex buffer/],
    ['rg.texture(1, {})', /资源名/],
    ['rg.vertexBuffer({ data: { 1: 1, 2: 2 } })', /数组/],
    ['rg.vertexBuffer({ data: ["1", 2] })', /数组/],
    ['rg.vertexBuffer({ usage: "dynamic", capacity: 1e9 })', /容量/],
    ['rg.mesh({ vertexBuffers:{ position:{ id:"__vertex_1" } }, vertexCount: 1 })', /资源句柄/],
    ['rg.texture("x", {source:"https://example.org/a.png"})', /source/],
    ['rg.outputTarget().setDepth({enabled:1})', /布尔值/],
    ['rg.font("f", {source: "undeclared.otf"})', /未在 config/],
  ] as const)('checks SDK inputs: %s', async (body, reason) => {
    const runtime = createRuntime()
    try {
      await expect(
        runtime.compile(
          `export function setup(){ rg.outputTarget(); ${body} } export function render(){}`,
          {},
        ),
      ).rejects.toThrow(reason)
    } finally {
      runtime.close()
    }
  })

  it('invalidates an in-flight font load and can be closed repeatedly', async () => {
    const start = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<Uint8Array>()
    const runtime = new JsRenderRuntime({
      loadFont: () => {
        start.resolve()
        return pending.promise
      },
    })
    const loading = runtime.compile(
      idle.replace('rg.outputTarget()', "rg.outputTarget(); rg.font('ui')"),
      {},
    )
    await start.promise
    await runtime.compile(idle, {})
    pending.resolve(defaultFont)
    await expect(loading).rejects.toThrow(/已失效/)
    const graph = await runtime.buildGraph(frame)
    expect(graph.resources.has('ui')).toBe(false)
    runtime.close()
    runtime.close()
    await expect(runtime.buildGraph(frame)).rejects.toThrow(/尚未编译/)
  })
})

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertTextLength,
  collectLiveResources,
  RenderGraphBuilder,
  RenderPassBuilder,
} from '@/core/custom-effects/runtime/render-graph/graph'
import type { SvgDocument } from '@/core/custom-effects/runtime/svg/document'

const fontBytes = readFileSync(
  new URL('../public/fonts/NotoSansSC-Regular.otf', import.meta.url),
) as unknown as Uint8Array

function buildTemplateGraph() {
  const builder = new RenderGraphBuilder()
  const vertexBuffer = builder.vertexBuffer('vertices', {
    data: [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1],
    type: 'float32',
  })
  const mesh = builder.mesh('quad', {
    vertexBuffers: { position: vertexBuffer },
    topology: 'triangles',
    vertexCount: 6,
    attributes: { position: { components: 2, type: 'float32' } },
  })
  const program = builder.program('passthrough', {
    vertex: '#version 300 es\nvoid main(){}',
    fragment: '#version 300 es\nvoid main(){}',
  })
  const mainInput = builder.externalTexture('MAIN_INPUT')
  const output = builder.outputTarget('__output__')
  const pass = new RenderPassBuilder('output')
  pass.write(output)
  pass.drawMesh({
    mesh,
    program,
    uniforms: {
      u_input: { type: 'sampler2D', value: { name: mainInput, offset: 0 } },
      u_progress: { type: 'float', value: 0.5 },
    },
  })
  builder.addPass(pass.pass)
  return { builder, output }
}

describe('custom effect render graph', () => {
  it('compiles the default MAIN_INPUT -> output graph', () => {
    const { builder, output } = buildTemplateGraph()
    const graph = builder.compile(output)

    expect(graph.output).toBe('__output__')
    expect(graph.resources.get('MAIN_INPUT')?.kind).toBe('external-texture')
    expect(graph.resources.get(output)?.kind).toBe('output-target')
    expect(graph.passes).toHaveLength(1)
    expect(graph.passes[0].reads).toContain('MAIN_INPUT')
    expect(graph.passes[0].colors).toEqual([{ resource: output, attachment: 'color' }])
  })

  it('orders producer passes before consumers', () => {
    const builder = new RenderGraphBuilder()
    const target = builder.renderTarget('blur-a', { format: 'rgba8' })
    const output = builder.outputTarget('__output__')
    builder.program('copy', {
      vertex: '#version 300 es\nvoid main(){}',
      fragment: '#version 300 es\nvoid main(){}',
    })

    const first = new RenderPassBuilder('blur-a')
    first.write(target)
    builder.addPass(first.pass)

    const second = new RenderPassBuilder('output')
    second.write(output)
    second.read(target)
    builder.addPass(second.pass)

    const graph = builder.compile(output)
    expect(graph.passes.map((pass) => pass.id)).toEqual(['blur-a', 'output'])
  })

  it('rejects sampler references to unknown textures', () => {
    const builder = new RenderGraphBuilder()
    const output = builder.outputTarget('__output__')
    builder.program('bad', {
      vertex: '#version 300 es\nvoid main(){}',
      fragment: '#version 300 es\nvoid main(){}',
    })
    const pass = new RenderPassBuilder('output')
    pass.write(output)
    pass.drawMesh({
      mesh: 'missing-mesh',
      program: 'bad',
      uniforms: { u_input: { type: 'sampler2D', value: 'missing' } },
    })
    builder.addPass(pass.pass)

    expect(() => builder.compile(output)).toThrow(/未知资源|invalid|未知 Mesh/)
  })

  it('rejects a graph output without a producer', () => {
    const builder = new RenderGraphBuilder()
    const output = builder.outputTarget('__output__')
    expect(() => builder.compile(output)).toThrow(/没有生产者/)
  })
  it('keeps mipmap, anisotropy, sRGB and sampled depth descriptors', () => {
    const builder = new RenderGraphBuilder()
    const target = builder.renderTarget('scene', {
      format: 'rgba8',
      colorSpace: 'srgb',
      mipmaps: true,
      anisotropy: 4,
      depth: { format: 'depth24', sampled: true, clear: 0.25 },
    })
    const resource = builder.getResource(target)
    expect(resource).toMatchObject({
      kind: 'render-target',
      descriptor: {
        format: 'rgba8',
        colorSpace: 'srgb',
        mipmaps: true,
        anisotropy: 4,
      },
      depth: { format: 'depth24', sampled: true, clear: 0.25 },
    })
  })

  it('rejects sRGB on formats without an sRGB internal format', () => {
    const builder = new RenderGraphBuilder()
    expect(() => builder.renderTarget('bad', { format: 'r8', colorSpace: 'srgb' })).toThrow(
      /srgb.*rgba8/,
    )
  })

  it('rejects invalid anisotropy and depth descriptor values', () => {
    const builder = new RenderGraphBuilder()
    expect(() => builder.renderTarget('bad-aniso', { anisotropy: 0.5 })).toThrow(/anisotropy/)
    expect(() =>
      builder.renderTarget('bad-depth', { depth: { format: 'depth24', clear: 2 } }),
    ).toThrow(/depth\.clear/)
  })

  it('rejects depth sampler references without a sampled depth attachment', () => {
    const builder = new RenderGraphBuilder()
    const scene = builder.renderTarget('scene', { width: 4, height: 4, format: 'rgba8' })
    const output = builder.outputTarget('__output__')
    const vertexBuffer = builder.vertexBuffer('vertices', {
      data: [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1],
      type: 'float32',
    })
    const mesh = builder.mesh('quad', {
      vertexBuffers: { position: vertexBuffer },
      topology: 'triangles',
      vertexCount: 6,
      attributes: { position: { components: 2, type: 'float32' } },
    })
    builder.program('p', {
      vertex: '#version 300 es\nvoid main(){}',
      fragment: '#version 300 es\nvoid main(){}',
    })
    const pass = new RenderPassBuilder('output')
    pass.write(output)
    pass.drawMesh({
      mesh,
      program: 'p',
      uniforms: {
        u_depth: { type: 'sampler2D', value: { name: scene, offset: 0, depth: true } },
      },
    })
    builder.addPass(pass.pass)

    expect(() => builder.compile(output)).toThrow(/depth\.sampled/)
  })

  it('builds text, glyph-run and vector draw commands', () => {
    const builder = new RenderGraphBuilder()
    const output = builder.outputTarget('__output__')
    const font = builder.font('ui', { family: 'Noto Sans SC' })
    builder.updateFontData(font, fontBytes)
    const text = builder.textLayout('title', {
      font,
      text: 'LightCut',
      style: { size: 48, color: [1, 1, 1, 1], anchor: 'top-left' },
      position: [24, 32],
    })
    const glyphRun = builder.glyphRun('word', {
      font,
      text: 'LC',
      size: 64,
      atlas: 'msdf',
      transforms: [{ position: [10, 20], reveal: 0.5 }],
    })
    const vector = builder.vector('badge', {} as SvgDocument)
    const pass = new RenderPassBuilder('output')
    pass.write(output)
    pass.drawText({ layout: text, blend: 'premultiplied' })
    pass.drawGlyphRun({ run: glyphRun })
    pass.drawVector({
      document: vector,
      transform: [1, 0, 0, 1, 0, 0],
      width: 256,
      height: 256,
      opacity: 0.8,
    })
    builder.addPass(pass.pass)

    const graph = builder.compile(output)
    expect(graph.resources.get(font)?.kind).toBe('font')
    expect(graph.resources.get(text)?.kind).toBe('text-layout')
    expect(graph.resources.get(glyphRun)?.kind).toBe('glyph-run')
    expect(graph.resources.get(vector)?.kind).toBe('vector')
    expect(graph.passes[0].commands.map((command) => command.type)).toEqual([
      'text',
      'glyph-run',
      'vector',
    ])
  })

  it('rejects atlas page sizes the text renderer could not lay out', () => {
    const builder = new RenderGraphBuilder()
    // 32 虽满足旧的 >= 32 规则，但放不下一格 64px 字形，构建期就该拒绝。
    expect(() => builder.font('tiny', { family: 'Noto Sans SC', atlas: { pageSize: 32 } })).toThrow(
      /atlas.pageSize 至少要容纳 64px 字形/,
    )
    expect(() =>
      builder.font('padded', { family: 'Noto Sans SC', atlas: { pageSize: 128, padding: 60 } }),
    ).toThrow(/atlas.pageSize 至少要容纳 64px 字形/)
    expect(() =>
      builder.font('fraction', { family: 'Noto Sans SC', atlas: { pageSize: 512.5 } }),
    ).toThrow(/atlas.pageSize 必须是/)
    expect(() =>
      builder.font('zero-padding', {
        family: 'Noto Sans SC',
        atlas: { pageSize: 512, padding: 0 },
      }),
    ).toThrow(/atlas.padding 必须是正整数/)

    // 合法参数与默认值保持一致：构建器和渲染器看到同一个 pageSize/padding。
    expect(
      builder.font('ok', { family: 'Noto Sans SC', atlas: { pageSize: 128, padding: 4 } }),
    ).toBe('ok')
    expect(builder.font('defaults', { family: 'Noto Sans SC' })).toBe('defaults')
  })
  it('rejects text and glyph commands that reference unknown fonts', () => {
    const builder = new RenderGraphBuilder()
    const output = builder.outputTarget('__output__')
    const pass = new RenderPassBuilder('output')
    pass.write(output)
    pass.drawText({ layout: 'missing-text' })
    builder.addPass(pass.pass)

    expect(() => builder.compile(output)).toThrow(/未知 Text/)
  })

  it('collects only the resources the compiled passes reference', () => {
    const { builder, output } = buildTemplateGraph()
    builder.vertexBuffer('unused', { data: [0, 0], type: 'float32' })
    const graph = builder.compile(output)
    const live = collectLiveResources(graph)

    expect(live.has('vertices')).toBe(true)
    expect(live.has(output)).toBe(true)
    expect(live.has('unused')).toBe(false)
  })

  it('rejects new resources and programs after the graph is sealed', () => {
    const { builder, output } = buildTemplateGraph()
    builder.vertexBuffer('dynamic', { data: [0, 0], type: 'float32', usage: 'dynamic' })
    builder.seal()

    expect(() => builder.vertexBuffer('late', { data: [0, 0], type: 'float32' })).toThrow(
      /必须在 setup\(\) 之前创建/,
    )
    expect(() =>
      builder.program('late-program', {
        vertex: '#version 300 es\nvoid main(){}',
        fragment: '#version 300 es\nvoid main(){}',
      }),
    ).toThrow(/必须在 setup\(\) 之前创建/)
    expect(() => builder.addPass(new RenderPassBuilder('late').pass)).toThrow(
      /必须在 setup\(\) 之前创建/,
    )

    // 原地更新不是结构变更，封存后仍然允许。
    expect(() => builder.updateBuffer('dynamic', [1, 1])).not.toThrow()
    expect(() => builder.compile(output)).not.toThrow()
  })
})

describe('text character budget', () => {
  it('accepts text up to the budget and rejects anything longer', () => {
    expect(() => assertTextLength('Text t', 'a'.repeat(2048))).not.toThrow()
    expect(() => assertTextLength('Text t', 'a'.repeat(2049))).toThrow(/字符上限/)
  })
})

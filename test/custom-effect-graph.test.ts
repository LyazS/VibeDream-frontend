import { describe, expect, it } from 'vitest'
import {
  RenderGraphBuilder,
  RenderPassBuilder,
} from '@/core/custom-effects/runtime/render-graph/graph'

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
})

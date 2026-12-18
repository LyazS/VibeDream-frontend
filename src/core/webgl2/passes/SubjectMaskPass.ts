import type { RenderPass } from '../renderchain/RenderPass'
import type { RenderPassContext } from '../renderchain/RenderPassContext'
import type { RenderTargetPool } from '../runtime/RenderTargetPool'
import vertex from '../shaders/copy.vert?raw'
import fragment from '../shaders/subject-mask.frag?raw'

/** 蒙版按有效像素做两次一维滤波，再与旋正后的原画合成。没有覆盖时直接传递原纹理。 */
export class SubjectMaskPass implements RenderPass {
  readonly id: string
  output: string
  private allocated = false
  constructor(
    private itemId: string,
    private input: string,
    private targets: Pick<RenderTargetPool, 'releaseRenderTarget'>,
  ) {
    this.id = input + ':mask'
    this.output = input
  }
  render(ctx: RenderPassContext) {
    this.output = this.input
    const binding = ctx.maskBindings?.get(this.itemId)
    if (!binding) return
    const mask = ctx.textures.get('mask:' + this.itemId)
    const source = ctx.textures.get(this.input)
    if (!source || !mask) throw Error('主体蒙版纹理缺失')
    const gl = ctx.gl
    const program = ctx.runtime.programs.createProgram(vertex, fragment)
    gl.useProgram(program)
    ctx.runtime.bindFullscreenQuad(program)
    const uniform = (key: string) => gl.getUniformLocation(program, key)
    gl.uniform1i(uniform('u_source'), 0)
    gl.uniform1i(uniform('u_mask'), 1)
    gl.uniform1i(uniform('u_invert'), binding.invert ? 1 : 0)
    let current = mask.texture
    const draw = (id: string, mode: number, radius: number, x: number, y: number) => {
      this.allocated = true
      const { width, height } = mode ? mask : source
      const target = ctx.targets.ensureRenderTarget(id, width, height)
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer)
      gl.viewport(0, 0, width, height)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, source.texture)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, current)
      gl.uniform2f(uniform('u_step'), x, y)
      gl.uniform1i(uniform('u_radius'), radius)
      gl.uniform1i(uniform('u_mode'), mode)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
      current = target.texture
    }
    const filter = (mode: number, radius: number) => {
      if (!radius) return
      draw(this.id + ':x', mode, radius, 1 / mask.width, 0)
      draw(this.id + ':y', mode, radius, 0, 1 / mask.height)
    }
    const expand = binding.expandPx ?? 0
    filter(expand > 0 ? 1 : 2, Math.abs(expand))
    filter(3, binding.featherPx ?? 0)
    draw(this.id, 0, 0, 0, 0)
    gl.activeTexture(gl.TEXTURE0)
    this.output = this.id
  }
  dispose() {
    if (this.allocated)
      for (const suffix of ['', ':x', ':y']) this.targets.releaseRenderTarget(this.id + suffix)
  }
}

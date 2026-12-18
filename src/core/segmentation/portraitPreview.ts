import { ProgramManager } from '@/core/webgl2/runtime/ProgramManager'

// Canvas 2D 与 WebGL 预览共用薄荷绿，与自选主体的保留点区分。
export const MASK_OVERLAY_RGB = [128, 255, 204] as const

const vertex = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const fragment = `#version 300 es
precision highp float;
uniform sampler2D source;
uniform sampler2D mask;
uniform int divider;
uniform int mode;
out vec4 color;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  p.y = textureSize(source, 0).y - 1 - p.y;
  color = texelFetch(source, p, 0);
  if (p.x < divider) return;
  float a = texelFetch(mask, p, 0).r;
  if (mode == 1) color = vec4(vec3(a), 1.0);
  else if (mode == 2) color.rgb = mix(color.rgb, vec3(${MASK_OVERLAY_RGB.join(', ')}) / 255.0 * color.a, a * 0.5);
  else color *= a;
}`

/** 实时结果和已保存草稿共用同一种单通道纹理，原画无需 getImageData。 */
export function createPortraitPreview(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height)
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false })
  if (!gl || Math.max(width, height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null
  const programs = new ProgramManager(gl)
  const program = programs.createProgram(vertex, fragment)
  gl.useProgram(program)
  gl.disable(gl.DITHER)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  const texture = (unit: number, name: string, format: number) => {
    const tex = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height)
    gl.uniform1i(gl.getUniformLocation(program, name), unit)
    return tex
  }
  const source = texture(0, 'source', gl.RGBA8)
  const mask = texture(1, 'mask', gl.R8)
  const divider = gl.getUniformLocation(program, 'divider')
  const mode = gl.getUniformLocation(program, 'mode')
  let first = true
  return {
    draw(frame: HTMLCanvasElement, alpha: Uint8Array, left: number, view: string) {
      gl.activeTexture(gl.TEXTURE0)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, frame)
      gl.activeTexture(gl.TEXTURE1)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED, gl.UNSIGNED_BYTE, alpha)
      gl.uniform1i(divider, left)
      gl.uniform1i(mode, view === 'matte' ? 1 : view === 'overlay' ? 2 : 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      // 只在第一次上传后同步检查纹理配置，避免每帧等待 GPU。
      if (gl.isContextLost() || (first && gl.getError() !== gl.NO_ERROR))
        throw Error('人像预览不可用')
      first = false
      return canvas
    },
    dispose() {
      gl.deleteTexture(source)
      gl.deleteTexture(mask)
      programs.dispose()
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}

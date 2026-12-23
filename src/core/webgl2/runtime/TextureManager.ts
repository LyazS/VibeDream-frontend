import type { MaskPlane } from '@/core/segmentation/frames'
import type { TextureResource } from '@/core/webgl2/types'

type UploadSource = TexImageSource

/**
 * 统一管理所有“可被 shader 读取”的 texture。
 *
 * 这个类不关心 texture 是视频帧、图片、文本位图、3D LUT 还是离屏结果，
 * 它只负责：
 * - 以字符串 ID 建立查找关系
 * - 保证 texture 尺寸与上传源一致
 * - 统一设置第一阶段需要的采样参数
 */
export class TextureManager {
  private readonly textures = new Map<string, TextureResource>()

  constructor(private readonly gl: WebGL2RenderingContext) {}

  /**
   * 确保某个 textureId 对应的 GPU texture 存在且尺寸匹配。
   *
   * 若尺寸不一致，会直接重建 texture。
   * 这样上层不必自己维护 “这张 texture 当前是几乘几” 的额外状态。
   */
  ensureTexture(id: string, width: number, height: number): TextureResource {
    return this.ensureTexture2D(id, width, height)
  }

  ensureTexture3D(id: string, width: number, height: number, depth: number): TextureResource {
    const existing = this.textures.get(id)
    if (
      existing
      && existing.target === '3d'
      && existing.width === width
      && existing.height === height
      && existing.depth === depth
    ) {
      return existing
    }

    this.disposeTexture(id)
    const texture = this.createTexture(id)
    this.gl.bindTexture(this.gl.TEXTURE_3D, texture)
    this.gl.texParameteri(this.gl.TEXTURE_3D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR)
    this.gl.texParameteri(this.gl.TEXTURE_3D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR)
    this.gl.texParameteri(this.gl.TEXTURE_3D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE)
    this.gl.texParameteri(this.gl.TEXTURE_3D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE)
    this.gl.texParameteri(this.gl.TEXTURE_3D, this.gl.TEXTURE_WRAP_R, this.gl.CLAMP_TO_EDGE)
    this.gl.texImage3D(
      this.gl.TEXTURE_3D,
      0,
      this.gl.RGBA8,
      width,
      height,
      depth,
      0,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      null,
    )

    const resource: TextureResource = {
      id,
      texture,
      target: '3d',
      width,
      height,
      depth,
    }
    this.textures.set(id, resource)
    return resource
  }

  private ensureTexture2D(id: string, width: number, height: number): TextureResource {
    const existing = this.textures.get(id)
    if (
      existing
      && existing.target === '2d'
      && existing.width === width
      && existing.height === height
    ) {
      return existing
    }

    this.disposeTexture(id)
    const texture = this.createTexture(id)
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture)
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR)
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR)
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE)
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE)
    this.gl.texImage2D(
      this.gl.TEXTURE_2D,
      0,
      this.gl.RGBA,
      width,
      height,
      0,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      null,
    )

    const resource: TextureResource = { id, texture, target: '2d', width, height }
    this.textures.set(id, resource)
    return resource
  }

  /**
   * 把一个可上传源写入指定 texture。
   *
   * 当前策略：
   * - 始终走 `texImage2D`，实现简单，先保证正确性
   *
   * 后续如果要进一步优化视频上传，可以在这里改成尺寸稳定时走 `texSubImage2D`。
   */
  uploadSource(id: string, source: UploadSource, width: number, height: number): TextureResource {
    const resource = this.ensureTexture2D(id, width, height)

    this.gl.bindTexture(this.gl.TEXTURE_2D, resource.texture)
    this.gl.texImage2D(
      this.gl.TEXTURE_2D,
      0,
      this.gl.RGBA,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      source,
    )

    resource.width = width
    resource.height = height
    return resource
  }

  /** LUMINANCE 将原始 Y 复制到 RGB，alpha 恒为 1，绕过浏览器的视频色阶转换。 */
  uploadGray(id: string, { width, height, alpha }: MaskPlane) {
    const resource = this.ensureTexture2D(id, width, height)
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, resource.texture)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    try {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.LUMINANCE,
        width,
        height,
        0,
        gl.LUMINANCE,
        gl.UNSIGNED_BYTE,
        alpha,
      )
      return resource
    } finally {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    }
  }

  private readonly maskFrames = new WeakMap<WebGLTexture, WeakRef<Uint8Array>>()
  uploadMask(id: string, { width, height, alpha }: MaskPlane) {
    const resource = this.ensureTexture2D(id, width, height)
    const cached = this.maskFrames.get(resource.texture)
    if (cached?.deref() === alpha) return
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, resource.texture)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    try {
      if (cached)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED, gl.UNSIGNED_BYTE, alpha)
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, alpha)
      this.maskFrames.set(resource.texture, new WeakRef(alpha))
    } finally {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    }
  }

  uploadData3D(
    id: string,
    data: Uint8Array,
    width: number,
    height: number,
    depth: number,
  ): TextureResource {
    const resource = this.ensureTexture3D(id, width, height, depth)

    this.gl.bindTexture(this.gl.TEXTURE_3D, resource.texture)
    this.gl.texImage3D(
      this.gl.TEXTURE_3D,
      0,
      this.gl.RGBA8,
      width,
      height,
      depth,
      0,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      data,
    )

    resource.width = width
    resource.height = height
    resource.depth = depth
    return resource
  }

  /**
   * 通过逻辑 ID 查回 texture；找不到返回 null，避免上层直接接触 Map。
   */
  get(id: string): TextureResource | null {
    return this.textures.get(id) || null
  }

  /**
   * 释放单个 texture。
   */
  remove(id: string): void {
    this.disposeTexture(id)
  }

  /**
   * 释放当前管理的全部 texture。
   */
  clear(): void {
    for (const id of Array.from(this.textures.keys())) {
      this.disposeTexture(id)
    }
  }

  private createTexture(id: string): WebGLTexture {
    const texture = this.gl.createTexture()
    if (!texture) {
      throw new Error(`Failed to create texture for ${id}`)
    }
    return texture
  }

  private disposeTexture(id: string): void {
    const resource = this.textures.get(id)
    if (!resource) {
      return
    }

    this.gl.deleteTexture(resource.texture)
    this.textures.delete(id)
  }
}

/// <reference types="@webgpu/types" />

// 复用同一个 ONNX 设备。一个 Worker 同时只处理一帧，输入和读回缓冲可跨帧复用。
export class PortraitGpu {
  private readonly prepare: GPUComputePipeline
  private readonly pack: GPUComputePipeline
  private readonly rgb: GPUBuffer
  private readonly normalized: GPUBuffer
  private readonly packed: GPUBuffer
  private readonly readback: GPUBuffer
  private readonly size: number

  constructor(
    private readonly device: GPUDevice,
    private readonly width: number,
    private readonly height: number,
  ) {
    const size = width * height
    this.size = size
    const bytes = Math.ceil(size / 4) * 4 + 4 // 首字是非有限值标志
    if (size * 12 > device.limits.maxStorageBufferBindingSize)
      throw Error('画面超过 WebGPU 缓冲区上限')
    this.rgb = device.createBuffer({
      size: 12 * size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    })
    this.packed = device.createBuffer({
      size: bytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    })
    this.readback = device.createBuffer({
      size: bytes,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    })
    // 着色器中的浮点除法可能被改写为乘近似倒数。使用与 WASM 路径完全相同的 256 个 float32。
    this.normalized = device.createBuffer({
      size: 256 * 4,
      usage: GPUBufferUsage.STORAGE,
      mappedAtCreation: true,
    })
    const table = new Float32Array(this.normalized.getMappedRange())
    for (let i = 0; i < table.length; ++i) table[i] = i / 255
    this.normalized.unmap()
    this.prepare = this.pipeline(`
      @group(0) @binding(0) var frame: texture_external;
      @group(0) @binding(1) var<storage,read_write> rgb: array<f32>;
      @group(0) @binding(2) var<storage,read> table: array<f32>;
      @compute @workgroup_size(16,16) fn main(@builtin(global_invocation_id) t: vec3u) {
        if (t.x >= ${width}u || t.y >= ${height}u) { return; }
        let v = textureLoad(frame, t.xy);
        let color = vec3u(round(clamp(v.rgb, vec3f(0.0), vec3f(1.0)) * 255.0));
        let i = t.y * ${width}u + t.x;
        rgb[i] = table[color.r];
        rgb[i + ${size}u] = table[color.g];
        rgb[i + ${2 * size}u] = table[color.b];
      }
    `)
    this.pack = this.pipeline(`
      struct Result { invalid: atomic<u32>, pixels: array<u32> }
      @group(0) @binding(0) var<storage,read> alpha: array<f32>;
      @group(0) @binding(1) var<storage,read_write> result: Result;
      // 用 24 位尾数计算 Math.round(a * 255)。直接 f32 乘法会把半格下方的值舍入到半格。
      fn quantize(a: f32) -> u32 {
        if (a < 1.0 / 512.0) { return 0u; }
        if (a >= 1.0) { return 255u; }
        let bits = bitcast<u32>(a);
        let mantissa = (bits & 0x7fffffu) | 0x800000u;
        let shift = 149u - (bits >> 23u);
        return (((mantissa * 255u) >> shift) + 1u) >> 1u;
      }
      @compute @workgroup_size(128) fn main(@builtin(global_invocation_id) t: vec3u) {
        if (t.x >= ${Math.ceil(size / 4)}u) { return; }
        var word = 0u;
        for (var j = 0u; j < 4u; j++) {
          let i = t.x * 4u + j;
          if (i < ${size}u) {
            let a = alpha[i];
            if ((bitcast<u32>(a) & 0x7f800000u) == 0x7f800000u) {
              atomicOr(&result.invalid, 1u);
            } else {
              word |= quantize(a) << (j * 8u);
            }
          }
        }
        result.pixels[t.x] = word;
      }
    `)
  }

  private pipeline(code: string) {
    return this.device.createComputePipeline({
      layout: 'auto',
      compute: { entryPoint: 'main', module: this.device.createShaderModule({ code }) },
    })
  }

  private dispatch(
    encoder: GPUCommandEncoder,
    pipeline: GPUComputePipeline,
    resources: GPUBindingResource[],
    x: number,
    y = 1,
  ) {
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: resources.map((resource, binding) => ({ resource, binding })),
      }),
    )
    pass.dispatchWorkgroups(x, y)
    pass.end()
  }

  input(frame: VideoFrame) {
    if (frame.displayWidth !== this.width || frame.displayHeight !== this.height)
      throw Error('人像输入尺寸变化')
    const encoder = this.device.createCommandEncoder()
    const source = this.device.importExternalTexture({ source: frame })
    this.dispatch(
      encoder,
      this.prepare,
      [source, { buffer: this.rgb }, { buffer: this.normalized }],
      Math.ceil(this.width / 16),
      Math.ceil(this.height / 16),
    )
    this.device.queue.submit([encoder.finish()])
    return this.rgb
  }

  async alpha(buffer: GPUBuffer) {
    const encoder = this.device.createCommandEncoder()
    encoder.clearBuffer(this.packed, 0, 4)
    this.dispatch(
      encoder,
      this.pack,
      [{ buffer }, { buffer: this.packed }],
      Math.ceil(this.size / 512),
    )
    encoder.copyBufferToBuffer(this.packed, 0, this.readback, 0, this.readback.size)
    this.device.queue.submit([encoder.finish()])
    await this.readback.mapAsync(GPUMapMode.READ)
    try {
      const bytes = this.readback.getMappedRange()
      if (new Uint32Array(bytes, 0, 1)[0]) throw Error('RVM 输出无效')
      return new Uint8Array(bytes, 4, this.size).slice()
    } finally {
      this.readback.unmap()
    }
  }
}

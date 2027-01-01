import { abortable } from '@/core/utils/abortable'
import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { drawUpright, readFrames } from '../tracking/reader'
import { VideoInput } from './input'
import { inferMask } from './model'
import type { StreamJob, Backend } from './streamProtocol'

// 倒推时每像素只暂存一位，按约 4 MiB 封成 Blob。按相反顺序逐块读取并释放。
class ReverseMasks {
  private chunks: Blob[] = []
  private pending: Uint8Array<ArrayBuffer>[] = []
  private readonly stride: number
  constructor(private size: number) {
    this.stride = Math.ceil(size / 8)
  }
  private flush() {
    this.chunks.push(new Blob(this.pending))
    this.pending = []
  }
  push(alpha: Uint8Array) {
    const packed = new Uint8Array(this.stride)
    for (let i = 0; i < this.size; i++) if (alpha[i]) packed[i >> 3] |= 1 << (i & 7)
    this.pending.push(packed)
    if (this.pending.length * this.stride >= 4 * 1024 ** 2) this.flush()
  }
  async *ascending(signal: AbortSignal) {
    if (this.pending.length) this.flush()
    while (this.chunks.length) {
      const bytes = new Uint8Array(await abortable(this.chunks.pop()!.arrayBuffer(), signal))
      for (let offset = bytes.length - this.stride; offset >= 0; offset -= this.stride) {
        const alpha = new Uint8Array(this.size)
        for (let i = 0; i < this.size; i++)
          if (bytes[offset + (i >> 3)] & (1 << (i & 7))) alpha[i] = 255
        yield alpha
      }
    }
  }
}

/** 一条流只在一个 Worker 内解码、旋正和维护时序记忆。 */
export async function* streamMasks(
  { file, source, range, model, subject }: StreamJob,
  backend: Backend,
  signal: AbortSignal,
  progress: (percent: number) => void,
) {
  signal.throwIfAborted()
  const { start, stop, width, height } = range
  const input = new VideoInput()
  const media = new BunnyMedia(file)
  let canvas: OffscreenCanvas | undefined
  try {
    await abortable(media.ready, signal)
    const target = (canvas = new OffscreenCanvas(width, height))
    const ctx = target.getContext('2d')
    if (!ctx) throw new Error('无法创建分割画布')
    ctx.globalCompositeOperation = 'copy'
    let completed = 0
    const sweep = async function* (first: number, last: number) {
      for await (const { image, index } of readFrames(media, source, first, last, signal)) {
        drawUpright(ctx, source, image)
        const job = input.prepare(
          target,
          model,
          backend,
          !subject
            ? { task: 'portrait' }
            : subject.anchor === index
              ? { task: 'anchor', prior: subject.alpha }
              : { task: 'propagate', last: index === last },
        )
        const { alpha } = await abortable(inferMask(job), signal)
        progress((++completed / (stop - start)) * 100)
        yield alpha
      }
    }
    if (!subject) {
      yield* sweep(start, stop - 1)
      return
    }
    const { anchor, alpha } = subject
    // 锚帧只用于初始化传播记忆，交付时保留调用方提供的像素。
    for await (const _ of sweep(anchor, anchor)) break
    if (start < anchor) {
      const buffer = new ReverseMasks(width * height)
      for await (const data of sweep(anchor - 1, start)) buffer.push(data)
      yield* buffer.ascending(signal)
    }
    yield alpha
    if (anchor + 1 < stop) yield* sweep(anchor + 1, stop - 1)
  } finally {
    if (canvas) canvas.width = canvas.height = 0
    // 单项清理失败不能掩盖解码或推理错误。
    for (const release of [() => input.dispose(), () => media.dispose()]) {
      try {
        await release()
      } catch (error) {
        console.warn('释放分割资源失败', error)
      }
    }
  }
}

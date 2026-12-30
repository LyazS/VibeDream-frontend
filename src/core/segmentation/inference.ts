import type { OnnxModelLoadProgress } from '@/core/onnx'
import type { MaskPrior } from './correction'

export type MaskPrompt =
  | { kind: 'keep' | 'exclude'; x: number; y: number }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number }

export type Model = 'rvm-mobilenetv3' | 'rvm-resnet50' | 'edgetam' | 'sam2.1-bplus'
export interface MaskModelProgress extends OnnxModelLoadProgress {
  part: string
}

export interface MaskJob {
  model: Model | 'sam2.1-hiera-tiny'
  width: number
  height: number
  image: ImageData | VideoFrame
  size: 1024
  imageId?: number
  restart?: boolean
  points: { x: number; y: number; label: number }[]
  reset: boolean
  prior?: MaskPrior
  backend: 'webgpu' | 'wasm'
  video: boolean
}

export function promptPoints(prompts: MaskPrompt[]): MaskJob['points'] {
  return prompts.flatMap((p) =>
    p.kind === 'box'
      ? [
          { x: p.x0, y: p.y0, label: 2 },
          { x: p.x1, y: p.y1, label: 3 },
        ]
      : [{ x: p.x, y: p.y, label: p.kind === 'keep' ? 1 : 0 }],
  )
}

/** A worker owns all recurrent state. After GPU loss replay from the anchor in a fresh worker. */
export class MaskInference {
  private worker?: Worker
  private canvas?: OffscreenCanvas
  private cancel?: () => void
  backend: MaskJob['backend'] = 'gpu' in navigator ? 'webgpu' : 'wasm'
  constructor(
    readonly model: MaskJob['model'],
    readonly video: boolean,
    private status: (progress: MaskModelProgress) => void,
  ) {}
  async infer(
    source: HTMLCanvasElement,
    prompts: MaskPrompt[],
    reset: boolean,
    signal: AbortSignal,
    prior?: MaskPrior,
    restart = false,
  ) {
    signal.throwIfAborted()
    const { width, height } = source
    const size = 1024
    const object = !this.model.startsWith('rvm-')
    let image: MaskJob['image']
    if (!object && this.backend === 'webgpu') {
      // 保留旋正后的画布颜色和尺寸，跨线程转移帧句柄。
      image = new VideoFrame(source, { timestamp: 0 })
    } else {
      const canvas = (this.canvas ??= new OffscreenCanvas(
        object ? size : width,
        object ? size : height,
      ))
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
      image = ctx.getImageData(0, 0, canvas.width, canvas.height)
    }
    const job: MaskJob = {
      model: this.model,
      video: this.video,
      width,
      height,
      points: promptPoints(prompts),
      prior,
      restart,
      reset,
      image,
      size,
      backend: this.backend,
    }
    return (await this.run(job, signal)).alpha
  }

  select(image: ImageData, imageId: number, prompts: MaskPrompt[], signal: AbortSignal) {
    return this.run(
      {
        model: this.model,
        video: false,
        width: image.width,
        height: image.height,
        points: promptPoints(prompts),
        reset: true,
        image,
        imageId,
        size: 1024,
        backend: this.backend,
      },
      signal,
    )
  }

  private async run(job: MaskJob, signal: AbortSignal) {
    signal.throwIfAborted()
    const { image } = job
    let timeout: number | undefined
    const abort = () => this.dispose()
    signal.addEventListener('abort', abort, { once: true })
    try {
      const worker = (this.worker ??= new Worker(
        new URL('./inference.worker.ts', import.meta.url),
        {
          type: 'module',
        },
      ))
      return await new Promise<{ alpha: Uint8Array; score?: number }>((resolve, reject) => {
        this.cancel = () => reject(signal.reason ?? new DOMException('已取消', 'AbortError'))
        const watchdog = () => {
          clearTimeout(timeout)
          timeout = window.setTimeout(() => reject(Error('推理超时')), 120000)
        }
        watchdog()
        worker.onerror = (e) => reject(Error(e.message || '推理线程异常'))
        worker.onmessageerror = () => reject(Error('推理线程消息无效'))
        worker.onmessage = ({ data }) => {
          if (this.worker !== worker || signal.aborted) return
          if (data.progress) {
            watchdog()
            this.status(data.progress)
          } else if (data.error) reject(Error(data.error))
          else if (data.alpha instanceof Uint8Array && data.alpha.length === job.width * job.height)
            resolve(data)
          else reject(Error('推理输出尺寸无效'))
        }
        worker.postMessage(job, [image instanceof ImageData ? image.data.buffer : image])
      })
    } catch (error) {
      this.dispose()
      throw error
    } finally {
      if (!(image instanceof ImageData)) image.close()
      clearTimeout(timeout)
      this.cancel = undefined
      signal.removeEventListener('abort', abort)
    }
  }
  fallback() {
    if (this.backend !== 'webgpu') return false
    this.dispose()
    this.backend = 'wasm'
    return true
  }
  dispose() {
    if (this.worker) {
      this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null
      this.worker.terminate()
    }
    this.worker = undefined
    this.cancel?.()
    this.cancel = undefined
  }
}

import { AnalysisWorker } from '../runtime/worker'
import {
  promptPoints,
  modelProgress,
  type MaskJob,
  type MaskModelProgress,
  type MaskPrompt,
} from './input'

/** 仅复用当前脚本的点选引擎。每次选择均从原尺寸像素重新编码。 */
export class MaskInference {
  private worker?: AnalysisWorker
  backend: MaskJob['backend'] = 'gpu' in navigator ? 'webgpu' : 'wasm'

  constructor(
    readonly model: MaskJob['model'],
    private status: (progress: MaskModelProgress) => void,
  ) {}

  async select(image: ImageData, prompts: MaskPrompt[], signal: AbortSignal) {
    signal.throwIfAborted()
    const { width, height } = image
    const job: MaskJob = {
      model: this.model,
      width,
      height,
      points: promptPoints(prompts),
      image,
      task: 'select',
      backend: this.backend,
    }
    try {
      const worker = (this.worker ??= new AnalysisWorker(
        () => new Worker(new URL('./inference.worker.ts', import.meta.url), { type: 'module' }),
      ))
      return await worker.request(job, {
        signal,
        idleMs: 120000,
        transfer: [image.data.buffer],
        validProgress: modelProgress,
        onProgress: this.status,
        valid: (value: { alpha: Uint8Array; score: number }) =>
          value?.alpha instanceof Uint8Array &&
          value.alpha.length === width * height &&
          Number.isFinite(value.score),
      })
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  fallback() {
    if (this.backend !== 'webgpu') return false
    this.backend = 'wasm'
    return true
  }

  dispose() {
    this.worker?.dispose()
    this.worker = undefined
  }
}

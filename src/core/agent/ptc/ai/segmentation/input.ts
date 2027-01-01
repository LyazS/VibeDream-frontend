import { validFraction } from '../runtime/progress'
import type { OnnxModelLoadProgress } from '@/core/agent/ptc/ai/onnx'

export type MaskPrompt =
  | { kind: 'keep' | 'exclude'; x: number; y: number }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number }

export type Model = 'rvm-mobilenetv3' | 'rvm-resnet50' | 'edgetam' | 'sam2.1-bplus'
export interface MaskModelProgress extends OnnxModelLoadProgress {
  part: string
}

export function modelProgress(event: MaskModelProgress) {
  return (
    typeof event?.part === 'string' &&
    [
      'checking-cache',
      'loading-from-cache',
      'downloading-model',
      'initializing-session',
      'ready',
    ].includes(event.stage) &&
    (event.progress === undefined || validFraction(event.progress))
  )
}

export const maskInputSize = 1024
export type VideoTask =
  | { task: 'portrait' }
  | { task: 'anchor'; prior: Uint8Array }
  | { task: 'propagate'; last: boolean }

export type MaskJob = {
  model: Model | 'sam2.1-hiera-tiny'
  width: number
  height: number
  image: ImageData | VideoFrame
  backend: 'webgpu' | 'wasm'
} & (VideoTask | { task: 'select'; points: ReturnType<typeof promptPoints> })

export function promptPoints(prompts: MaskPrompt[]) {
  return prompts.flatMap((p) =>
    p.kind === 'box'
      ? [
          { x: p.x0, y: p.y0, label: 2 },
          { x: p.x1, y: p.y1, label: 3 },
        ]
      : [{ x: p.x, y: p.y, label: p.kind === 'keep' ? 1 : 0 }],
  )
}

export class VideoInput {
  private canvas?: OffscreenCanvas
  prepare(
    source: OffscreenCanvas | HTMLCanvasElement,
    model: Model,
    backend: MaskJob['backend'],
    step: VideoTask,
  ): MaskJob {
    const { width, height } = source
    const object = step.task !== 'portrait'
    let image: MaskJob['image']
    if (!object && backend === 'webgpu') {
      // 保留旋正后的画布颜色和尺寸，跨线程转移帧句柄。
      image = new VideoFrame(source, { timestamp: 0 })
    } else {
      const canvas = (this.canvas ??= new OffscreenCanvas(
        object ? maskInputSize : width,
        object ? maskInputSize : height,
      ))
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
      image = ctx.getImageData(0, 0, canvas.width, canvas.height)
    }
    return { model, width, height, image, backend, ...step }
  }
  dispose() {
    if (this.canvas) this.canvas.width = this.canvas.height = 0
    this.canvas = undefined
  }
}

import { validPercent } from '../runtime/progress'
import { runStream } from '../runtime/stream'
import { modelProgress, type MaskModelProgress } from './input'
import type { Backend, StreamJob } from './streamProtocol'

/** 仅在第一帧推理开始交付进度或样本之前允许切换后端。重试仍使用入口取得的文件。 */
export async function* readMasks(
  job: StreamJob,
  signal: AbortSignal,
  assertActive: () => void,
  progress: (percent: number) => void,
  backend: Backend = 'gpu' in navigator ? 'webgpu' : 'wasm',
): AsyncGenerator<Uint8Array, void> {
  const { width, height, start, stop } = job.range
  let initialized = false
  try {
    const samples = runStream(
      () => new Worker(new URL('./stream.worker.ts', import.meta.url), { type: 'module' }),
      { ...job, backend },
      stop - start,
      {
        signal,
        assertActive,
        validProgress: (event: number | MaskModelProgress) =>
          typeof event === 'number' ? validPercent(event) : modelProgress(event),
        onProgress(event) {
          if (typeof event === 'number') {
            initialized = true
            progress(event)
          }
        },
        valid: (alpha: Uint8Array) =>
          alpha instanceof Uint8Array && alpha.length === width * height,
      },
    )
    for await (const alpha of samples) {
      initialized = true
      yield alpha
    }
  } catch (error) {
    signal.throwIfAborted()
    assertActive()
    if (initialized || backend !== 'webgpu') throw error
    yield* readMasks(job, signal, assertActive, progress, 'wasm')
  }
}

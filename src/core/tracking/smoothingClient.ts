import pLimit from 'p-limit'
import type { Samples } from './smoothing'

// Bound simultaneous copies and scratch buffers even when opening a large project.
const schedule = pLimit(2)
export function runSmoothing(copy: () => Samples) {
  return schedule(async () => {
    const worker = new Worker(new URL('./smoothing.worker.ts', import.meta.url), { type: 'module' })
    try {
      const data = copy()
      const count = data.confirmed.length
      return await new Promise<Float32Array>((resolve, reject) => {
        worker.onmessage = ({ data: output }) => {
          if (output instanceof Float32Array && output.length === count * 4) resolve(output)
          else reject(new Error('无效的平滑结果'))
        }
        worker.onerror = (event) => reject(new Error(event.message))
        worker.onmessageerror = () => reject(new Error('无法读取平滑结果'))
        worker.postMessage(data, [
          data.samples,
          data.times.buffer,
          data.confirmed.buffer,
          data.ends.buffer,
        ])
      })
    } finally {
      worker.terminate()
    }
  })
}

import type { RunOutput } from './sdk.generated'

export const MiB = 1024 ** 2
export const jsHeapLimit = 64 * MiB
export const mediaLimit = 256 * MiB
export type PtcMemory = Pick<RunOutput['runtime'], 'jsBytes' | 'mediaBytes'>

export const environmentReset = 'JS 运行环境已重置，之前的 state、函数及资源句柄已失效。'

/** 看板与模型提示共用常驻上限和字节阈值，临时计算空间不计入。 */
export function memoryMetrics(usage: PtcMemory) {
  const items = [
    { key: 'jsHeap', bytes: usage.jsBytes, limit: jsHeapLimit },
    { key: 'imagesAndArrays', bytes: usage.mediaBytes, limit: mediaLimit },
  ] as const
  return items.flatMap(({ key, bytes, limit }) => {
    if (bytes === undefined) return []
    const ratio = bytes / limit
    return [
      {
        key,
        usedMiB: Number((bytes / MiB).toFixed(1)),
        limitMiB: limit / MiB,
        ratio,
        high: ratio >= 0.8,
      },
    ]
  })
}

export function memorySummary(usage: PtcMemory, highOnly = false) {
  const labels = { jsHeap: 'JS 堆', imagesAndArrays: '图像与数组' }
  return memoryMetrics(usage)
    .filter(({ high }) => !highOnly || high)
    .map(({ key, usedMiB, limitMiB }) => `${labels[key]} ${usedMiB}/${limitMiB} MiB`)
    .join('，')
}

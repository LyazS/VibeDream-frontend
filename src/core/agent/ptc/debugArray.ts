import type { NDArrayCore } from 'numpy-ts/core'

/** 转置和切片按逻辑索引采样。仅把样本转成可打印的值。 */
export function previewArray(a: NDArrayCore) {
  const length = Math.min(5, a.size)
  return Array.from({ length }, (_, i) => {
    const x = a.iget(length === 1 ? 0 : Math.round((i * (a.size - 1)) / (length - 1)))
    if (typeof x === 'object') return String(x)
    if (a.dtype === 'bool') return !!x
    const value = Number(x)
    return Object.is(value, -0) ? '-0' : Number.isFinite(value) ? value : String(value)
  })
}

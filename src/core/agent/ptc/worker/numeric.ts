import * as np from 'numpy-ts/core'
import type { NumericArray } from '@/core/asset/files'
import { check, PtcError } from '../shared/protocol'
import { isImage, isND } from './compute'
import { computeSignatures, dtypes } from '../shared/computeManifest'

type ND = np.NDArrayCore
type DType = NumericArray['dtype']
type Budget = (bytes: number) => void

function dtype(v: unknown = 'float64'): DType {
  check(
    typeof v === 'string' && dtypes.some((type) => type === v),
    '不支持的 dtype',
    'invalid_value',
  )
  return v as DType
}
function num(v: unknown): number {
  check(typeof v === 'number' && Number.isFinite(v), '需要有限数')
  return v
}
function int(v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const n = num(v)
  check(Number.isSafeInteger(n) && n >= min && n <= max, '整数参数越界', 'invalid_range')
  return n
}
function dimensions(v: unknown, reshape = false) {
  const shape = Array.isArray(v) ? v : [v]
  check(shape.length > 0 && shape.length <= 8, '需要 1 到 8 个维度', 'invalid_range')
  check(shape.filter((n) => n === -1).length <= 1, '只能推导一维')
  return shape.map((n) => (n === -1 && reshape ? -1 : int(n, 1)))
}
function axis(v: unknown, n: number) {
  const k = int(v, -n, n - 1)
  return k < 0 ? k + n : k
}
function nd(value: unknown): ND {
  check(isND(value), '需要数组句柄', 'invalid_handle')
  return value
}
const scalarOrND = (v: unknown) => (isND(v) ? v : num(v))
function count(shape: readonly number[]) {
  return shape.reduce((s, n) => s * n, 1)
}
function broadcast(values: unknown[], reserve: Budget) {
  const shape: number[] = []
  for (const v of values)
    if (isND(v)) {
      for (const [i, n] of [...v.shape].reverse().entries()) {
        const previous = shape[i] ?? 1
        check(n === previous || n === 1 || previous === 1, '形状无法广播', 'invalid_range')
        shape[i] = n === 1 ? previous : n
      }
    }
  reserve(count(shape) * 16)
}
function inputShape(v: unknown, depth = 0): number[] {
  if (!Array.isArray(v)) {
    check(typeof v === 'boolean' || typeof v === 'number', '数组只接受数字和布尔值')
    return []
  }
  check(depth < 8 && v.length > 0, '维度为空或超过 8 维')
  const child = inputShape(v[0], depth + 1)
  for (let i = 1; i < v.length; i++)
    check(inputShape(v[i], depth + 1).join() === child.join(), '数组形状不规则')
  return [v.length, ...child]
}
export function toNumeric(a: ND): NumericArray {
  const type = dtype(a.dtype)
  const data = a.copy().data
  check(
    data instanceof Uint8Array ||
      data instanceof Int32Array ||
      data instanceof Float32Array ||
      data instanceof Float64Array,
  )
  return { shape: [...a.shape], dtype: type, data: data.slice() }
}
export function fromNumeric(a: NumericArray) {
  return np.reshape(np.array(a.data, dtype(a.dtype)), a.shape)
}
function plain(value: unknown, boolean = false): unknown {
  if (Array.isArray(value)) return value.map((v) => plain(v, boolean))
  if (boolean) return !!value
  if (typeof value === 'object' && value && 're' in value && 'im' in value)
    return { re: num(value.re), im: num(value.im) }
  return num(typeof value === 'bigint' ? Number(value) : value)
}

function random(name: string, args: unknown[], reserve: Budget) {
  const [a, b, c] = args
  const size = (v: unknown) => {
    if (v === undefined) return
    const dims = dimensions(v)
    reserve(count(dims) * 16)
    return dims
  }
  switch (name) {
    case 'seed':
      return np.random.seed(int(a, 0, 0xffffffff))
    case 'random':
      return np.random.random(size(a))
    case 'choice': {
      const n = isND(a) ? a.size : int(a, 1)
      check(!isND(a) || a.shape.length === 1)
      const s = size(b)
      check(c === undefined || typeof c === 'boolean')
      if (c === false) {
        check(!s || count(s) <= n)
        reserve(n * 16)
      }
      return np.random.choice(isND(a) ? a : n, s, c ?? true)
    }
    case 'exponential':
      check(num(a) > 0)
      return np.random.exponential(num(a), size(b))
    case 'poisson':
      check(num(a) >= 0 && num(a) < 1e9)
      return np.random.poisson(num(a), size(b))
    case 'normal':
      check(num(b) >= 0)
      return np.random.normal(num(a), num(b), size(c))
    case 'uniform':
      check(num(b) > num(a))
      return np.random.uniform(num(a), num(b), size(c))
    case 'randint':
      check(num(b) > num(a))
      return np.random.randint(int(a, -2147483648), int(b, -2147483648, 2147483648), size(c))
    case 'binomial':
      check(num(b) >= 0 && num(b) <= 1)
      return np.random.binomial(int(a, 0, 1e7), num(b), size(c))
    default:
      throw new PtcError('unavailable', '未知分布')
  }
}
export function numeric(name: string, args: unknown[], reserve: Budget): unknown {
  const [x, y, z, w] = args
  check(Object.hasOwn(computeSignatures, 'np.' + name), '未知数值运算', 'unavailable')
  if (name.startsWith('random.')) return random(name.slice(7), args, reserve)
  switch (name) {
    case 'zeros':
    case 'ones':
    case 'full': {
      const shape = dimensions(x)
      reserve(count(shape) * 8)
      return name === 'full' ? np.full(shape, num(y), dtype(z)) : np[name](shape, dtype(y))
    }
    case 'array':
    case 'asarray': {
      if (name === 'asarray' && isND(x)) return y === undefined ? x : x.astype(dtype(y))
      if (name === 'asarray' && isImage(x)) {
        const shape = [x.height, x.width]
        if (x.layout === 'rgba8') shape.push(4)
        const type = dtype(y === undefined ? 'uint8' : y)
        reserve(x.data.length * (type === 'uint8' ? 1 : 9))
        const pixels = np.reshape(
          np.array(new Uint8Array(x.data.buffer, x.data.byteOffset, x.data.byteLength), 'uint8'),
          shape,
        )
        return type === 'uint8' ? pixels : pixels.astype(type)
      }
      check(Array.isArray(x), '需要数值数组')
      reserve(count(inputShape(x)) * 8)
      return np.array(x, dtype(y))
    }
    case 'arange': {
      const start = y === undefined ? 0 : num(x),
        stop = y === undefined ? num(x) : num(y),
        step = z === undefined ? 1 : num(z)
      check(step !== 0)
      reserve(Math.max(0, Math.ceil((stop - start) / step)) * 8)
      return np.arange(start, stop, step, dtype(w))
    }
    case 'linspace': {
      const n = z === undefined ? 50 : int(z, 1)
      reserve(n * 8)
      return np.linspace(num(x), num(y), n, dtype(w))
    }
    case 'eye': {
      const n = int(x, 1),
        m = y === undefined ? n : int(y, 1)
      reserve(n * m * 8)
      return np.eye(n, m, z === undefined ? 0 : int(z, -n, m), dtype(w))
    }
    case 'stack':
    case 'concatenate': {
      check(Array.isArray(x) && x.length > 0)
      const arrays = x.map(nd)
      reserve(arrays.reduce((s, v) => s + v.size * 16, 0))
      return np[name](
        arrays,
        axis(y === undefined ? 0 : y, arrays[0]!.shape.length + (name === 'stack' ? 1 : 0)),
      )
    }
    case 'add':
    case 'subtract':
    case 'multiply':
    case 'divide':
    case 'power':
    case 'less':
    case 'greater':
    case 'equal':
    case 'greater_equal':
    case 'less_equal':
    case 'not_equal': {
      check(isND(x) || isND(y), '至少需要一个数组')
      broadcast(args, reserve)
      const left = scalarOrND(x)
      return np[name](typeof left === 'number' ? np.array([left]) : left, scalarOrND(y))
    }
  }
  const a = nd(x),
    n = a.shape.length
  const dim = (v: unknown) => (v === undefined ? undefined : axis(v, n))
  switch (name) {
    case 'size':
      return a.size
    case 'tolist':
      check(a.size <= 4096, 'tolist 最多 4096 个元素', 'invalid_range')
      return { list: plain(a.tolist(), a.dtype === 'bool') }
    case 'reshape': {
      const shape = dimensions(y, true)
      const total = count(shape)
      check(total === a.size || (total < 0 && a.size % total === 0), '重塑前后元素数须相同')
      return np.reshape(a, shape)
    }
    case 'transpose': {
      if (y === undefined) return np.transpose(a)
      check(Array.isArray(y) && y.length === n)
      const axes = y.map((k) => axis(k, n))
      check(new Set(axes).size === n)
      return np.transpose(a, axes)
    }
    case 'slice': {
      check(args.length <= n + 1)
      const indices = args.slice(1).map((s, i) => {
        check(
          typeof s === 'string' && /^(?:-?\d+|(?:-?\d+)?:(?:-?\d+)?(?::(?:-?\d+)?)?)$/.test(s),
          '切片使用 ":" 或 "start:stop:step"',
        )
        const parts = s.split(':')
        if (parts.length === 1) axis(Number(s), a.shape[i]!)
        if (parts[2]) check(Number(parts[2]) !== 0)
        return s
      })
      return a.slice(...indices)
    }
    case 'where': {
      check(
        a.dtype === 'bool' && (args.length === 1 || args.length === 3),
        '需要布尔掩码和零或两个选项',
      )
      if (args.length === 1) {
        reserve(a.size * n * 8)
        return np.where(a)
      }
      broadcast(args, reserve)
      return np.where(a, scalarOrND(y), scalarOrND(z))
    }
    case 'abs':
    case 'sqrt':
    case 'sin':
    case 'cos':
    case 'exp':
    case 'log':
    case 'real':
    case 'imag':
      reserve(a.size * 16)
      return np[name](a)
    case 'mean':
    case 'std':
    case 'var':
    case 'min':
    case 'max':
    case 'sum':
    case 'argmin':
    case 'argmax':
      return np[name](a, dim(y))
    case 'sort':
    case 'argsort':
    case 'flip':
      return np[name](a, dim(y))
    case 'percentile': {
      const qs = Array.isArray(y) ? y : [y]
      check(qs.length > 0 && qs.every((q) => num(q) >= 0 && num(q) <= 100))
      const d = dim(z)
      reserve((d === undefined ? 1 : a.size / a.shape[d]!) * qs.length * 8)
      return np.percentile(a, Array.isArray(y) ? np.array(y) : num(y), d)
    }
    case 'histogram': {
      const bins = y === undefined ? 10 : int(y, 1, 65536)
      if (z === undefined) return np.histogram(a, bins)
      check(Array.isArray(z) && z.length === 2 && num(z[0]) < num(z[1]))
      return np.histogram(a, bins, [z[0], z[1]])
    }
    case 'extract':
      check(a.dtype === 'bool' && a.shape.join() === nd(y).shape.join())
      return np.extract(a, nd(y))
    case 'matmul': {
      const b = nd(y)
      check(n <= 2 && b.shape.length <= 2 && a.shape.at(-1) === b.shape[0])
      reserve((n === 2 ? a.shape[0]! : 1) * (b.shape[1] ?? 1) * 16)
      return np.matmul(a, b)
    }
    case 'fft':
    case 'ifft':
      reserve(a.size * 48)
      return np.fft[name](a, undefined, dim(y))
    case 'fft2':
    case 'ifft2':
      check(n >= 2)
      reserve(a.size * 48)
      return np.fft[name](a)
    case 'split': {
      const d = dim(z) ?? 0,
        length = a.shape[d]!
      if (!Array.isArray(y)) {
        const k = int(y, 1, 1024)
        check(length % k === 0)
        return np.split(a, k, d)
      }
      check(y.length < 1024 && y.every((p, i) => int(p, 1, length - 1) > (y[i - 1] ?? 0)))
      return np.split(a, y, d)
    }
    case 'average':
      return np.average(a, dim(y), z === undefined ? undefined : nd(z))
    case 'corrcoef':
    case 'cov': {
      const b = y === undefined ? undefined : nd(y)
      check(n <= 2 && (!b || b.shape.length <= 2))
      reserve(
        ((n === 1 ? 1 : a.shape[0]!) + (b ? (b.shape.length === 1 ? 1 : b.shape[0]!) : 0)) ** 2 *
          16,
      )
      return np[name](a, b)
    }
  }
  check(n === 2 && a.shape.every((d) => d > 0 && d <= 4096), '矩阵维度越界', 'invalid_range')
  reserve(a.size * 64)
  if (name === 'linalg.svd') {
    const { u, s, vt } = np.linalg.svd(a, false)
    return [u, s, vt]
  }
  if (name === 'linalg.lstsq') {
    const b = nd(y)
    check(b.shape[0] === a.shape[0] && b.shape.length <= 2)
    reserve(a.shape[1]! * (b.shape[1] ?? 1) * 16)
    const { x, residuals, rank, s } = np.linalg.lstsq(a, b)
    return [x, residuals, rank, s]
  }
  check(a.shape[0] === a.shape[1], '需要方阵')
  if (name === 'linalg.eig') {
    const { w, v } = np.linalg.eig(a)
    return [w, v]
  }
  if (name === 'linalg.inv' || name === 'linalg.det')
    return np.linalg[name === 'linalg.inv' ? 'inv' : 'det'](a)
  throw new PtcError('unavailable', '未知数值运算')
}

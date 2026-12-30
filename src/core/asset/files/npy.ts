import { AssetFileError, checkBudget } from './errors'

export const NPY_MAX_BYTES = 128 * 1024 * 1024
const types = {
  uint8: ['|u1', Uint8Array],
  int32: ['<i4', Int32Array],
  float32: ['<f4', Float32Array],
  float64: ['<f8', Float64Array],
  bool: ['|b1', Uint8Array],
} as const
type Dtype = keyof typeof types
export interface ArrayLayout {
  dtype: Dtype
  shape: number[]
}
export interface NumericArray extends ArrayLayout {
  data: Uint8Array | Int32Array | Float32Array | Float64Array
  /** 元素索引和各轴步长，支持反向切片和转置。 */
  offset?: number
  strides?: number[]
}

function invalid(): never {
  throw new AssetFileError('invalid_data', 'NPY 类型、布局或长度无效')
}

export function arrayBytes({ dtype, shape }: ArrayLayout) {
  if (
    typeof dtype !== 'string' ||
    !Object.hasOwn(types, dtype) ||
    !Array.isArray(shape) ||
    !shape.length ||
    shape.length > 8
  )
    invalid()
  let bytes = types[dtype][1].BYTES_PER_ELEMENT
  for (const n of shape) {
    if (!Number.isSafeInteger(n) || n < 1) invalid()
    checkBudget(n * bytes, NPY_MAX_BYTES)
    bytes *= n
  }
  return bytes
}

const magic = [147, 78, 85, 77, 80, 89, 1, 0]
function headerSize(bytes: Uint8Array) {
  if (bytes.length < 10 || magic.some((b, i) => bytes[i] !== b)) invalid()
  const size = 10 + bytes[8]! + bytes[9]! * 256
  if (size % 16 !== 0) invalid()
  return size
}

// 仅接受三个标量字段和十进制整数元组，绝不求值 Python 表达式。
export function parseNpy(bytes: Uint8Array, length = bytes.length): ArrayLayout {
  checkBudget(length, NPY_MAX_BYTES)
  const size = headerSize(bytes)
  if (bytes.length < size || bytes[size - 1] !== 10) invalid()
  const header = new TextDecoder().decode(bytes.subarray(10, size - 1))
  if (/[^ -~]/.test(header)) invalid()
  let rest = header.trim()
  if (!rest.startsWith('{') || !rest.endsWith('}')) invalid()
  rest = rest.slice(1, -1).trim()
  const fields = new Map<string, string>()
  while (rest) {
    const item =
      /^(['"])(descr|fortran_order|shape)\1\s*:\s*(False|'[^']*'|"[^"]*"|\([ 0-9,]*\))\s*(,|$)/.exec(
        rest,
      )
    if (!item || fields.has(item[2]!)) invalid()
    fields.set(item[2]!, item[3]!)
    rest = rest.slice(item[0].length).trimStart()
  }
  const descriptor = fields.get('descr')?.slice(1, -1)
  const dtype = (Object.keys(types) as Dtype[]).find((k) => types[k][0] === descriptor)
  const tuple = fields.get('shape')
  if (
    !dtype ||
    fields.get('fortran_order') !== 'False' ||
    !tuple?.startsWith('(') ||
    !tuple.includes(',')
  )
    invalid()
  const dims = tuple.slice(1, -1).trim().replace(/,$/, '').split(',')
  if (dims.length > 8 || dims.some((n) => !/^\d+$/.test(n.trim()))) invalid()
  const shape = dims.map(Number)
  if (size + arrayBytes({ dtype, shape }) !== length) invalid()
  return { dtype, shape }
}

export async function inspectNpy(file: Blob) {
  checkBudget(file.size, NPY_MAX_BYTES)
  const size = headerSize(new Uint8Array(await file.slice(0, 10).arrayBuffer()))
  const layout = parseNpy(new Uint8Array(await file.slice(0, size).arrayBuffer()), file.size)
  if (layout.dtype === 'bool') {
    for (let start = size; start < file.size; start += 1024 ** 2) {
      const chunk = new Uint8Array(await file.slice(start, start + 1024 ** 2).arrayBuffer())
      if (chunk.some((v) => v > 1)) invalid()
    }
  }
  return layout
}

export function decodeNpy(bytes: Uint8Array<ArrayBuffer>, meta: ArrayLayout): NumericArray {
  const { dtype, shape } = parseNpy(bytes)
  if (
    meta.dtype !== dtype ||
    !Array.isArray(meta.shape) ||
    meta.shape.length !== shape.length ||
    shape.some((n, i) => n !== meta.shape[i])
  )
    invalid()
  const data = new types[dtype][1](
    bytes.buffer,
    bytes.byteOffset + headerSize(bytes),
    arrayBytes({ dtype, shape }) / types[dtype][1].BYTES_PER_ELEMENT,
  )
  if (dtype === 'bool' && data.some((x) => x > 1)) invalid()
  return { dtype, shape, data }
}

export function validateArray(input: NumericArray) {
  const bytes = arrayBytes(input)
  const { dtype, shape, data, offset = 0, strides } = input
  const ArrayType = types[dtype][1]
  if (
    !(data instanceof ArrayType) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= data.length
  )
    invalid()
  const count = bytes / ArrayType.BYTES_PER_ELEMENT
  if (strides !== undefined) {
    if (!Array.isArray(strides) || strides.length !== shape.length) invalid()
    let min = offset,
      max = offset
    for (let i = 0; i < shape.length; i++) {
      const stride = strides[i]!
      if (!Number.isSafeInteger(stride)) invalid()
      const span = stride * (shape[i]! - 1)
      min += Math.min(0, span)
      max += Math.max(0, span)
    }
    if (min < 0 || max >= data.length) invalid()
  } else if (offset + count > data.length) invalid()
  return { bytes, count }
}

export function encodeNpy(input: NumericArray, available = Infinity) {
  const { bytes, count } = validateArray(input)
  const { dtype, shape, data, offset = 0, strides } = input
  const [descriptor, ArrayType] = types[dtype]
  const dict =
    "{'descr': '" +
    descriptor +
    "', 'fortran_order': False, 'shape': (" +
    shape.join(', ') +
    ',), }'
  const size = Math.ceil((dict.length + 11) / 64) * 64
  checkBudget(size + bytes, NPY_MAX_BYTES)
  checkBudget(data.byteLength + 2 * (size + bytes), available)
  const result = new Uint8Array(size + bytes)
  result.set(magic)
  new DataView(result.buffer).setUint16(8, size - 10, true)
  result.set(new TextEncoder().encode(dict.padEnd(size - 11) + '\n'), 10)
  const values = new ArrayType(result.buffer, size)
  if (!strides) values.set(data.subarray(offset, offset + count))
  else
    for (let i = 0; i < count; i++) {
      let index = offset,
        remaining = i
      for (let axis = shape.length - 1; axis >= 0; axis--) {
        index += (remaining % shape[axis]!) * strides[axis]!
        remaining = Math.floor(remaining / shape[axis]!)
      }
      values[i] = data[index]!
    }
  if (dtype === 'bool' && values.some((x) => x > 1)) invalid()
  return result
}

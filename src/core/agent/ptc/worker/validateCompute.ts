import { isImage, isND } from './compute'
import { dtypes, parameters, resultLimit } from '../shared/computeManifest'
import { argumentError } from '../shared/protocol'

export function checkLimit(name: string, v: unknown) {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < resultLimit.min || v > resultLimit.max)
    argumentError(name, v, 'integer ' + resultLimit.min + '..' + resultLimit.max, 'invalid_range')
  return v
}

// Validate the declared shapes of arguments before loading OpenCV or NumPy. The
// algorithms retain the checks that depend on two inputs or an actual buffer.
export function validateCompute(method: string, args: unknown[]) {
  const fields = parameters[method]!
  for (let i = 0; i < args.length; i++) {
    const value = args[i]
    const { name, type } = fields[Math.min(i, fields.length - 1)]!
    if (method === 'np.slice' && i > 0) {
      if (
        typeof value !== 'string' ||
        !/^(?:-?\d+|(?:-?\d+)?:(?:-?\d+)?(?::(?:-?\d+)?)?)$/.test(value) ||
        Number(value.split(':')[2]) === 0
      )
        argumentError(
          'slices[' + (i - 1) + ']',
          value,
          '整数下标字符串或 start:stop:step，步长非零',
        )
      continue
    }
    if (name === 'limit') checkLimit(name, value)
    if (method === 'cv.crop' && i > 0) {
      const min = i <= 2 ? 0 : 1
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > 1e7)
        argumentError(name, value, min ? '正整数像素' : '非负整数像素', 'invalid_range')
    }
    if (
      method === 'cv.threshold' &&
      (i === 1 || i === 2) &&
      (typeof value !== 'number' || value < 0 || value > 255)
    )
      argumentError(name, value, '0..255', 'invalid_range')
    if (type === 'Point' || type === 'Rect') {
      for (const key of type === 'Rect' ? ['x', 'y', 'width', 'height'] : ['x', 'y']) {
        const field = (value as Record<string, unknown> | null)?.[key]
        if (typeof field !== 'number') argumentError(name + '.' + key, field, 'number')
      }
    }
    if (name === 'axis') {
      const input = Array.isArray(args[0]) ? args[0][0] : args[0]
      if (isND(input)) {
        const n = input.shape.length + (method === 'np.stack' ? 1 : 0)
        if (typeof value !== 'number' || !Number.isInteger(value) || value < -n || value >= n)
          argumentError(name, value, 'integer ' + -n + '..' + (n - 1), 'invalid_range')
      }
    }
    switch (type) {
      case 'Gray8':
      case 'DisplayImage':
        if (!isImage(value)) argumentError(name, value, type, 'invalid_handle')
        if (type === 'Gray8' && value.layout !== 'gray8')
          argumentError(
            name,
            value.layout,
            'Gray8',
            'invalid_content_type',
            '先用 cv.cvtColor(image,cv.COLOR_RGBA2GRAY) 转灰度',
          )
        break
      case 'NDArrayRef':
        if (!isND(value)) argumentError(name, value, type, 'invalid_handle')
        break
      case 'number | NDArrayRef':
        if (!isND(value) && typeof value !== 'number') argumentError(name, value, type)
        break
      case 'DisplayImage | NDArrayRef | NumericList':
        if (!isND(value) && !isImage(value) && !Array.isArray(value))
          argumentError(name, value, type)
        break
      case 'number | number[]':
        if (
          typeof value !== 'number' &&
          (!Array.isArray(value) || !value.every((v) => typeof v === 'number'))
        )
          argumentError(name, value, type)
        break
      case 'Shape': {
        const dims = Array.isArray(value) ? value : [value]
        if (!dims.length || dims.length > 8)
          argumentError(name + '.length', dims.length, 'integer 1..8', 'invalid_range')
        let derived = false
        for (const [axis, d] of dims.entries()) {
          if (method === 'np.reshape' && d === -1 && !derived) {
            derived = true
            continue
          }
          if (!Number.isSafeInteger(d) || d < 1)
            argumentError(
              Array.isArray(value) ? name + '[' + axis + ']' : name,
              d,
              '正整数维度',
              'invalid_range',
            )
        }
        break
      }
      case 'DisplayImage[]':
      case 'NDArrayRef[]':
        if (!Array.isArray(value) || !value.length) argumentError(name, value, '非空 ' + type)
        for (const [index, item] of value.entries())
          if (!(type === 'DisplayImage[]' ? isImage(item) : isND(item)))
            argumentError(name + '[' + index + ']', item, type.slice(0, -2), 'invalid_handle')
        break
      case 'DType':
        if (!dtypes.some((t) => t === value))
          argumentError(name, value, dtypes.join(' | '), 'invalid_value')
        break
      case 'number':
      case 'boolean':
      case 'string':
        if (typeof value !== type) argumentError(name, value, type)
        break
      case 'NumericList':
      case 'Point[]':
      case 'number[][]':
      case 'number[]':
      case 'Contour[]':
        if (!Array.isArray(value)) argumentError(name, value, type)
        break
      case 'Point':
      case 'Rect':
      case 'CircleOptions':
        if (!value || typeof value !== 'object' || Array.isArray(value))
          argumentError(name, value, type)
        break
      case 'Color':
        if (typeof value !== 'number' && !Array.isArray(value)) argumentError(name, value, type)
        break
      default:
        if (
          /^\d/.test(type) &&
          (typeof value !== 'number' || !type.split(' | ').includes(String(value)))
        )
          argumentError(name, value, type)
    }
  }
}

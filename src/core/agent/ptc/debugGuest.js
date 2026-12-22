// QuickJS 内只读取自有数据属性。数组按逻辑顺序抽样，不复制完整缓冲区。
function _debug(internals) {
  'use strict'
  const { getHandle, fail, query, sweep } = internals
  const { isArray } = Array
  const { create, defineProperty, getOwnPropertyDescriptor: descriptor, hasOwn, keys, is } = Object
  const { isFinite } = Number
  const { round, min } = Math
  const { parse } = JSON
  const string = String
  const slice = Function.prototype.call.bind(String.prototype.slice)

  function native(op, id = 0) {
    const answer = parse(query(op, id))
    if (hasOwn(answer, 'error')) fail('invalid_value', answer.error, 'debug.' + op)
    return answer.value
  }

  function field(value, key, depth) {
    const d = descriptor(value, key)
    if (!d) return '[empty]'
    return hasOwn(d, 'value') ? preview(d.value, depth - 1) : '[accessor]'
  }

  function preview(value, depth) {
    const handle = getHandle(value)
    if (handle) {
      const prefix = handle.released ? 'Released ' : ''
      if (handle.kind === 'array') {
        const { shape, size, dtype } = handle.meta
        const out = { type: prefix + 'NDArray', shape: [...shape], size, dtype }
        if (!handle.released) out.sample = native('inspect', handle.id)
        return out
      }
      const { width, height, layout } = handle
      return { type: prefix + (handle.frame ? 'Frame' : 'Mat'), width, height, layout }
    }
    const tag = typeof value
    if (value === null || tag === 'boolean') return value
    if (tag === 'number') return is(value, -0) ? '-0' : isFinite(value) ? value : string(value)
    if (tag === 'string') return value.length > 160 ? slice(value, 0, 160) + '…' : value
    if (tag !== 'object') return '[' + tag + ']'
    if (isArray(value)) {
      const length = value.length
      if (!depth) return 'Array(' + length + ')'
      const sample = []
      const count = min(5, length)
      for (let i = 0; i < count; i++) {
        const index = count === 1 ? 0 : round((i * (length - 1)) / (count - 1))
        defineProperty(sample, i, { value: field(value, index, depth), enumerable: true })
      }
      return { type: 'Array', length, sample }
    }
    if (!depth) return '[object]'
    const result = create(null)
    const names = keys(value)
    for (let i = 0; i < min(16, names.length); i++) {
      const key = names[i]
      result[key] = field(value, key, depth)
    }
    if (names.length > 16) result['…'] = names.length - 16
    return result
  }
  return {
    inspect(value) {
      const result = preview(value, 3)
      if (getHandle(value) || isArray(value)) return result
      const type = value === null ? 'null' : typeof value === 'object' ? 'Object' : typeof value
      return { type, preview: result }
    },
    assert(ok, message) {
      if (!ok)
        fail('invalid_value', typeof message === 'string' ? message : '断言失败', 'debug.assert')
    },
    memory() {
      sweep()
      return native('memory')
    },
  }
}

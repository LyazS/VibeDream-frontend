import { AssetFileError } from './errors'

function invalid(): never {
  throw new AssetFileError('input_mismatch', '只能写入字符串或可无损序列化的 JSON 对象和数组')
}

export function serializeJson(value: unknown): string {
  if (!value || typeof value !== 'object') invalid()
  const seen = new Set<object>()
  function visit(node: unknown) {
    if (typeof node === 'number' && Number.isFinite(node) && !Object.is(node, -0)) return
    if (node === null || typeof node === 'string' || typeof node === 'boolean') return
    if (typeof node !== 'object' || seen.has(node)) invalid()
    seen.add(node)
    const array = Array.isArray(node)
    const proto = Object.getPrototypeOf(node)
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) invalid()
    const keys = Reflect.ownKeys(node)
    if (array && keys.length !== node.length + 1) invalid()
    for (const key of keys) {
      if (array && key === 'length') continue
      if (
        typeof key !== 'string' ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length))
      )
        invalid()
      const property = Object.getOwnPropertyDescriptor(node, key)
      if (!property?.enumerable || !('value' in property)) invalid()
      visit(property.value)
    }
    seen.delete(node)
  }
  try {
    visit(value)
    return JSON.stringify(value)
  } catch {
    invalid()
  }
}

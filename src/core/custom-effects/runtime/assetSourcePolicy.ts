/**
 * 自定义效果包的资源来源策略。
 *
 * 效果包属于不可信输入：JavaScript 与 SVG 都不能让运行时向任意外部主机发起请求
 * （跨域请求本身可以当信标用，同源请求还能读到宿主接口的响应）。
 * 允许的来源只有三类：
 *
 * - 包内文件：调用方先按 `config.json` 的 files 清单校验，这里只处理 URL 形态；
 * - `blob:` / `data:`：运行时为包内图片、字体生成的实例级地址；
 * - 与页面同源的 http(s) 地址：显式配置的自托管字体等。
 *
 * 其它协议、协议相对地址（`//host`）和跨域地址一律拒绝。
 */

export type AssetSourceKind = 'font' | 'image'

const RUNTIME_OWNED_SCHEMES = new Set(['blob', 'data'])
const HTTP_SCHEMES = new Set(['http', 'https'])
const ABSOLUTE_SOURCE = /^(?:[a-z][a-z0-9+.-]*:|\/)/i

function sourceScheme(source: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(source)
  return match ? match[1]!.toLowerCase() : null
}

function pageOrigin(): string | null {
  const location = (globalThis as { location?: { origin?: string } }).location
  const origin = location?.origin
  return origin && origin !== 'null' ? origin : null
}

/** 是否形如绝对地址（带协议或指向站点根）。 */
export function isAbsoluteSource(source: string): boolean {
  return ABSOLUTE_SOURCE.test(source.trim())
}

/** 是否是运行时自己生成的地址（包内图片/字体的 blob: 与 data:）。 */
export function isRuntimeOwnedSource(source: string): boolean {
  const scheme = sourceScheme(source.trim())
  return scheme !== null && RUNTIME_OWNED_SCHEMES.has(scheme)
}

/**
 * 校验外部资源地址，返回可直接交给 `fetch` 的字符串；不合法时抛出可读错误。
 *
 * `kind === 'image'` 时只接受运行时自有地址（SVG 图片一律由包内字节转成 data:/blob:）。
 */
export function assertAllowedAssetSource(
  source: string,
  label: string,
  kind: AssetSourceKind,
): string {
  const value = source.trim()
  if (!value) throw new Error(`${label} 需要非空地址`)
  if (value.startsWith('//')) {
    throw new Error(`${label} 不允许协议相对地址: ${value}`)
  }

  const scheme = sourceScheme(value)
  // 图片不能依赖「相对页面 URL 解析」：无 scheme 的地址会被 fetch 当成同源请求，
  // 正好绕过本模块要拦的同源读取。包内图片必须先转成 data:/blob: 再走到这里。
  if (kind === 'image') {
    if (scheme !== null && RUNTIME_OWNED_SCHEMES.has(scheme)) return value
    throw new Error(`${label} 只支持包内图片或运行时生成的 blob:/data: 地址: ${value}`)
  }

  if (scheme === null) return value
  if (RUNTIME_OWNED_SCHEMES.has(scheme)) return value

  if (HTTP_SCHEMES.has(scheme)) {
    const origin = pageOrigin()
    let resolved: URL
    try {
      resolved = new URL(value, origin ?? 'https://invalid.local/')
    } catch {
      throw new Error(`${label} 地址无效: ${value}`)
    }
    if (origin !== null && resolved.origin === origin) return value
    throw new Error(`${label} 只支持与页面同源的地址: ${value}`)
  }

  throw new Error(`${label} 不支持该协议: ${value}`)
}

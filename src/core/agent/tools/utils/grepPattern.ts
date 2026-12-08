/** grep 正则编译与限额常量。 */

const MAX_PATTERN_LENGTH = 200

export const GREP_MAX_FILES = 2000
export const GREP_MAX_BYTES = 32 * 1024 * 1024
export const GREP_MAX_MATCHES = 200
export const GREP_MAX_HOST_LINES = 2000

export function compileGrepPattern(pattern: string, caseSensitive: boolean): RegExp {
  if (typeof pattern !== 'string' || !pattern) {
    throw new Error('grep 模式不能为空。')
  }
  if (pattern.length > MAX_PATTERN_LENGTH) throw new Error('grep 模式过长。')
  try {
    return new RegExp(pattern, caseSensitive ? '' : 'i')
  } catch {
    throw new Error('grep 模式不是合法正则。')
  }
}

/** 按换行切行；与读文件一致，保留原始行内容不做 trim。 */
export function splitGrepLines(content: string): string[] {
  if (content === '') return []
  const body = content.endsWith('\r\n')
    ? content.slice(0, -2)
    : content.endsWith('\n')
      ? content.slice(0, -1)
      : content
  return body.split(/\r?\n/)
}

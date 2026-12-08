/**
 * glob 模式编译：`*` 不跨 `/`，`**` 跨任意层级，`?` 单字符，`{a,b}` 分支。
 * 匹配目标是从起点到条目的相对路径（不含前导 `/`），不区分大小写。
 */

const MAX_PATTERN_LENGTH = 200

function escapeRegexCharacter(character: string): string {
  return /[.*+?^${}()|[\]\\]/.test(character) ? `\\${character}` : character
}

function normalizePattern(pattern: string): string {
  let normalized = pattern.trim()
  if (normalized.startsWith('/')) normalized = normalized.slice(1)
  return normalized
}

/**
 * 把 glob 编译成正则。模式为空、括号不平衡或层数过深时抛错，
 * 由工具转换为 `invalid_pattern`。
 */
export function compileGlobPattern(pattern: string): RegExp {
  const normalized = normalizePattern(pattern)
  if (!normalized) throw new Error('glob 模式不能为空。')
  if (normalized.length > MAX_PATTERN_LENGTH) throw new Error('glob 模式过长。')
  if (normalized.includes('\\')) throw new Error('glob 模式不能包含反斜杠。')

  let source = ''
  let braceDepth = 0
  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index]!
    if (character === '*') {
      if (normalized[index + 1] === '*') {
        index += 1
        if (normalized[index + 1] === '/') {
          index += 1
          source += '(?:.*/)?'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
      continue
    }
    if (character === '?') {
      source += '[^/]'
      continue
    }
    if (character === '{') {
      braceDepth += 1
      if (braceDepth > 3) throw new Error('glob 分支嵌套层数过深。')
      source += '(?:'
      continue
    }
    if (character === '}') {
      if (braceDepth === 0) throw new Error('glob 模式包含多余的 }。')
      braceDepth -= 1
      source += ')'
      continue
    }
    if (character === ',' && braceDepth > 0) {
      source += '|'
      continue
    }
    source += escapeRegexCharacter(character)
  }

  if (braceDepth !== 0) throw new Error('glob 模式的分支括号不平衡。')

  try {
    return new RegExp(`^${source}$`, 'i')
  } catch {
    throw new Error('glob 模式无法编译。')
  }
}

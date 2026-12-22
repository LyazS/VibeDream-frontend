import type { RunFailure } from './sdk.generated'

/** 卡片和纯文本错误用同一个位置。模型收到的结构化结果保留原始调用栈。 */
export function formatFailure(failure: RunFailure) {
  const frame = failure.frames?.[0]
  const line = frame?.line ?? failure.line
  if (!line) return failure.message
  const file = frame?.file.startsWith('/') ? frame.file + ' ' : ''
  const column = frame?.column ? ':' + frame.column : ''
  return `${file}L${line}${column} · ${failure.message}`
}

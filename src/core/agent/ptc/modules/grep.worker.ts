import { splitGrepLines } from '@/core/asset/files/grepPattern'

// 正则仅在可终止的专用 Worker 执行，超时不会阻塞编辑器。
self.onmessage = ({
  data,
}: {
  data: { matcher: RegExp; content: string; limit: number; context: number }
}) => {
  const lines = splitGrepLines(data.content)
  const hits = []
  for (const [i, text] of lines.entries()) {
    if (!data.matcher.test(text)) continue
    if (hits.length === data.limit) {
      self.postMessage({ hits, more: true })
      return
    }
    const n = data.context
    hits.push({
      line: i + 1,
      text,
      ...(n
        ? {
            context: {
              before: lines.slice(Math.max(0, i - n), i),
              after: lines.slice(i + 1, i + 1 + n),
            },
          }
        : {}),
    })
  }
  self.postMessage({ hits, more: false })
}

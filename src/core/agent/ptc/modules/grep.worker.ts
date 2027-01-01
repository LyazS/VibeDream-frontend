import { splitGrepLines } from '@/core/asset/files/grepPattern'
import type { LineHit } from '../shared/sdk.generated'

export type GrepJob = { matcher: RegExp; content: string; limit: number; context?: number }
export type GrepBatch = { more: boolean } & ({ hits: Omit<LineHit, 'path'>[] } | { count: number })

// 正则仅在可终止的专用 Worker 执行，超时不会阻塞编辑器。
// 只有正文模式会传 context（包括 0）。另两种模式仍需按行计数才能准确报告截断。
self.onmessage = ({ data }: MessageEvent<GrepJob>) => {
  const lines = splitGrepLines(data.content)
  const hits: Omit<LineHit, 'path'>[] | undefined = data.context === undefined ? undefined : []
  let count = 0
  let more = false
  for (const [i, text] of lines.entries()) {
    if (!data.matcher.test(text)) continue
    if (count === data.limit) {
      more = true
      break
    }
    count++
    if (!hits) continue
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
  self.postMessage((hits ? { hits, more } : { count, more }) satisfies GrepBatch)
}

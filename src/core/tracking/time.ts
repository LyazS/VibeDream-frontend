import { RENDERER_FPS } from '@/core/mediabunny/constant'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import type { Span } from './track'

export interface TimeSpan {
  startUs: number
  endUs: number
}

const toUs = (frame: number) => Math.round((frame * 1_000_000) / RENDERER_FPS)

export function clipTime(range: UnifiedTimeRange): TimeSpan {
  return { startUs: toUs(range.clipStartTime), endUs: toUs(range.clipEndTime) }
}

export function timelineToSourceUs({ timeRange }: { timeRange: UnifiedTimeRange }, frame: number) {
  const { timelineStartTime, timelineEndTime, clipStartTime, clipEndTime } = timeRange
  if (frame < timelineStartTime || frame >= timelineEndTime) return
  const progress = (frame - timelineStartTime) / (timelineEndTime - timelineStartTime)
  return toUs(clipStartTime + progress * (clipEndTime - clipStartTime))
}

export function intersects(a: TimeSpan, b: TimeSpan) {
  return a.startUs < b.endUs && b.startUs < a.endUs
}

// Last entry is the exclusive end of the final display interval.
export function frameAt(times: Float64Array, us: number, lo = 0, hi = times.length) {
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (times[mid] <= us) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

export function sourceSpan(times: Float64Array, { startUs, endUs }: TimeSpan): Span {
  const start = Math.max(0, frameAt(times, startUs))
  const end = Math.min(times.length - 1, frameAt(times, endUs - 1) + 1)
  if (end <= start) throw new Error('片段内没有可显示的视频帧')
  return { start, end }
}

export function timecode(us: number) {
  const ms = Math.round(Math.abs(us) / 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    (us < 0 ? '-' : '') +
    pad(Math.floor(ms / 60000)) +
    ':' +
    pad(Math.floor(ms / 1000) % 60) +
    '.' +
    String(ms % 1000).padStart(3, '0')
  )
}

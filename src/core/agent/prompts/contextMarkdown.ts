import { framesToTimecodeCompact as timecode } from '@/core/utils/timeUtils'

function validFrame(frame: number) {
  return Number.isSafeInteger(frame) && frame >= 0
}

export function playheadLine(frame: number) {
  return validFrame(frame)
    ? `- 播放头位置：${timecode(frame)}（帧号 ${frame}）`
    : '- 播放头位置：不可用'
}

export function timelineRangeLine(start: number, end: number) {
  const range =
    validFrame(start) && validFrame(end) && end >= start
      ? `${timecode(start)} ~ ${timecode(end)}`
      : '不可用'
  return `- 时间轴可视范围：${range}`
}

/** 文件名允许反引号，使用更长的 Markdown 分隔符保留原始路径。 */
export function pathText(path: string | null) {
  if (!path || /[\r\n]/.test(path)) return '不可用'
  const ticks = path.match(/`+/g)
  if (!ticks) return `\`${path}\``
  const longest = ticks.reduce((max, run) => Math.max(max, run.length), 0)
  const fence = '`'.repeat(longest + 1)
  return `${fence} ${path} ${fence}`
}

export function selectedClipLine(id: string, name?: string) {
  return `  - ${name?.replace(/[\r\n]+/g, ' ') || '未命名片段'} (\`${id}\`)`
}

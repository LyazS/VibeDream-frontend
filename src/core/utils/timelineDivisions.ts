import { FRAME_RATE } from '@/constants/TimeConstants'
import { calculatePixelsPerFrame, framesToTimecodeCompact } from './timeUtils'
import { calculateVisibleFrameRange, frameToPixel } from './timelineScaleUtils'

/** 主刻度、次刻度的帧间隔。由疏到密排列，距离相同时优先使用较大的间隔。 */
const levels = [
  [54000, 5400],
  [18000, 1800],
  [9000, 900],
  [5400, 540],
  [3600, 360],
  [1800, 180],
  [900, 90],
  [300, 30],
  [150, 15],
  [90, 9],
  [60, 6],
  [30, 3],
  [15, 3],
  [10, 2],
  [5, 1],
] as const

interface TimelineViewport {
  width: number
  totalDurationFrames: number
  zoomLevel: number
  scrollOffset: number
  maxVisibleDurationFrames?: number
}

interface TimeMark {
  time: number
  position: number
  label?: string
}

interface GridLine {
  time: number
  position: number
  isFrame: boolean
}

function formatLabel(time: number, showFrames: boolean) {
  const [clock, frames] = framesToTimecodeCompact(time).split('+')
  return showFrames ? `${clock}.${frames}f` : clock
}

/** 主编辑器和只读涂鸦面板共用。坐标以轨道内容区左边缘为原点，保留亚像素滚动。 */
export function getTimelineDivisions(viewport: TimelineViewport) {
  const { width, totalDurationFrames, zoomLevel, scrollOffset, maxVisibleDurationFrames } = viewport
  const pixels = calculatePixelsPerFrame(width, totalDurationFrames, zoomLevel)
  const position = (time: number) =>
    frameToPixel(time, width, totalDurationFrames, zoomLevel, scrollOffset)
  const marks: TimeMark[] = []
  const grid: GridLine[] = []
  if (pixels <= 0 || !Number.isFinite(pixels)) return { marks, grid, position }

  const { startFrames, endFrames } = calculateVisibleFrameRange(
    width,
    totalDurationFrames,
    zoomLevel,
    scrollOffset,
  )
  const ideal = 150 / pixels
  const [major, minor] = levels.reduce((best, level) =>
    Math.abs(level[0] - ideal) < Math.abs(best[0] - ideal) ? level : best,
  )
  const start = Math.max(0, Math.floor(startFrames / minor) * minor)
  const end = Math.ceil(Math.min(endFrames, maxVisibleDurationFrames ?? endFrames) / minor) * minor
  for (let time = start; time <= end; time += minor) {
    const x = position(time)
    if (x < -50 || x > width + 50) continue
    marks.push({
      time,
      position: x,
      label: time % major === 0 ? formatLabel(time, major < FRAME_RATE) : undefined,
    })
  }

  // 背景网格按秒分隔，高倍放大时补齐帧线，主网格位置只画一次。
  const pixelsPerSecond = pixels * FRAME_RATE
  const seconds =
    pixelsPerSecond >= 100 ? 1 : pixelsPerSecond >= 50 ? 2 : pixelsPerSecond >= 20 ? 5 : 10
  const interval = seconds * FRAME_RATE
  const step = seconds === 1 ? 1 : interval
  const first = Math.max(0, Math.floor(startFrames / interval) * interval)
  const last = Math.min(totalDurationFrames, Math.ceil(endFrames / interval) * interval)
  for (let time = first; time <= last; time += step) {
    const isFrame = time % interval !== 0
    if (isFrame && (time < startFrames || time > endFrames)) continue
    grid.push({ time, position: position(time), isFrame })
  }
  return { marks, grid, position }
}

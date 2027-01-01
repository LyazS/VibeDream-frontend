import { yieldToMain } from '@/core/utils/abortable'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import { sceneFrames } from './frames'

/**
 * 峰值检测配置（基于 Prominence）
 */
interface PeakDetectionConfig {
  /** 最小 prominence 值（默认 0.03） */
  minProminence?: number
  /** 最小绝对高度（过滤噪声，默认 0.02） */
  minHeight?: number
  /** 峰值之间的最小距离（帧数，默认 1） */
  minDistance?: number
}

/**
 * 峰值信息
 */
interface PeakInfo {
  index: number
  value: number
  prominence: number
  leftBase: number
  rightBase: number
}

/**
 * 场景检测配置（增强版）
 */
interface SceneDetectorAdvConfig {
  /** 峰值检测配置 */
  peakDetection?: PeakDetectionConfig
  /** 帧缩放最大尺寸（默认600） */
  maxSize?: number
  /** 进度回调 */
  onProgress?: (current: number, total: number) => void
  /** 取消信号 */
  signal?: AbortSignal
}

function countHueAndSaturation(
  r: number,
  g: number,
  b: number,
  histH: Float32Array,
  histS: Float32Array,
) {
  r /= 255
  g /= 255
  b /= 255

  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min

  let h = 0
  let s = 0

  if (delta !== 0) {
    s = (delta / max) * 255

    if (max === r) {
      h = 60 * (((g - b) / delta) % 6)
    } else if (max === g) {
      h = 60 * ((b - r) / delta + 2)
    } else {
      h = 60 * ((r - g) / delta + 4)
    }

    if (h < 0) {
      h += 360
    }
  }

  // 色相是环形的，359° 附近舍入到 180 时要回到红色的 0 号桶。
  histH[Math.round(h / 2) % 180]++
  histS[Math.round(s)]++
}

/**
 * 计算帧的颜色直方图（HSV空间的H和S通道），同时进行缩放优化
 * @param frame 原始视频帧
 * @param canvas 本次检测复用的缩放画布
 * @param maxSize 长边的最大尺寸
 * @returns 归一化的直方图数组 [H: 180, S: 256]
 */
function calculateColorHistogram(
  frame: VideoFrame,
  canvas: OffscreenCanvas,
  maxSize: number,
): Float32Array {
  const width = frame.displayWidth
  const height = frame.displayHeight

  // 计算缩放比例
  let scale: number
  if (width > height) {
    scale = maxSize / width
  } else {
    scale = maxSize / height
  }

  const newWidth = Math.round(width * scale)
  const newHeight = Math.round(height * scale)

  if (canvas.width !== newWidth) canvas.width = newWidth
  if (canvas.height !== newHeight) canvas.height = newHeight
  const ctx = canvas.getContext('2d', { willReadFrequently: true })

  if (!ctx) {
    throw new Error('无法获取Canvas上下文')
  }

  // 绘制并缩放帧（只绘制一次）
  ctx.globalCompositeOperation = 'copy'
  ctx.drawImage(frame, 0, 0, newWidth, newHeight)

  // 直接获取像素数据
  const imageData = ctx.getImageData(0, 0, newWidth, newHeight)
  const data = imageData.data

  // 初始化直方图
  const histH = new Float32Array(180) // H通道: 0-179
  const histS = new Float32Array(256) // S通道: 0-255

  // 遍历像素计算直方图
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]

    countHueAndSaturation(r, g, b, histH, histS)
  }

  // 归一化
  const totalPixels = data.length / 4
  for (let i = 0; i < 180; i++) {
    histH[i] /= totalPixels
  }
  for (let i = 0; i < 256; i++) {
    histS[i] /= totalPixels
  }

  // 合并直方图
  const hist = new Float32Array(180 + 256)
  hist.set(histH, 0)
  hist.set(histS, 180)

  return hist
}

/**
 * 计算两个直方图之间的差异（使用相关性）
 * @param hist1 第一个直方图
 * @param hist2 第二个直方图
 * @returns 差异值（0-1之间，越大表示差异越大）
 */
function calculateHistogramDiff(hist1: Float32Array, hist2: Float32Array): number {
  if (hist1.length !== hist2.length) {
    throw new Error('直方图长度不一致')
  }

  // 计算均值
  let mean1 = 0
  let mean2 = 0
  for (let i = 0; i < hist1.length; i++) {
    mean1 += hist1[i]
    mean2 += hist2[i]
  }
  mean1 /= hist1.length
  mean2 /= hist2.length

  // 计算相关性
  let numerator = 0
  let denominator1 = 0
  let denominator2 = 0

  for (let i = 0; i < hist1.length; i++) {
    const diff1 = hist1[i] - mean1
    const diff2 = hist2[i] - mean2

    numerator += diff1 * diff2
    denominator1 += diff1 * diff1
    denominator2 += diff2 * diff2
  }

  const denominator = Math.sqrt(denominator1 * denominator2)

  if (denominator === 0) {
    return 0
  }

  const correlation = numerator / denominator

  // 转换为差异值（相关性越高，差异越小）
  return 1.0 - correlation
}

/**
 * 计算单个峰的 prominence
 * Prominence = 峰值高度 - 左右两侧最高鞍点的高度
 * @param diffs 差异值数组
 * @param peakIdx 峰值索引
 * @returns prominence 信息
 */
function calculateProminence(
  diffs: number[],
  peakIdx: number,
): { prominence: number; leftBase: number; rightBase: number } {
  const peakValue = diffs[peakIdx]

  // 向左搜索：找到比当前峰更高的点或边界，记录路径上的最小值
  let leftMin = peakValue
  let leftBase = peakIdx
  for (let i = peakIdx - 1; i >= 0; i--) {
    if (diffs[i] > peakValue) {
      break
    }
    if (diffs[i] < leftMin) {
      leftMin = diffs[i]
      leftBase = i
    }
  }

  // 向右搜索：找到比当前峰更高的点或边界，记录路径上的最小值
  let rightMin = peakValue
  let rightBase = peakIdx
  for (let i = peakIdx + 1; i < diffs.length; i++) {
    if (diffs[i] > peakValue) {
      break
    }
    if (diffs[i] < rightMin) {
      rightMin = diffs[i]
      rightBase = i
    }
  }

  // Prominence = 峰值 - 两侧鞍点中较高的那个
  const prominence = peakValue - Math.max(leftMin, rightMin)

  return { prominence, leftBase, rightBase }
}

/**
 * 查找所有局部极大值点
 * @param diffs 差异值数组
 * @returns 局部极大值索引数组
 */
function findLocalMaxima(diffs: number[]): number[] {
  const maxima: number[] = []

  for (let i = 1; i < diffs.length - 1; i++) {
    if (diffs[i] > diffs[i - 1] && diffs[i] > diffs[i + 1]) {
      maxima.push(i)
    }
    // 处理平顶峰：连续相等的最大值取中点
    else if (diffs[i] === diffs[i - 1] && diffs[i] > diffs[i + 1]) {
      let start = i - 1
      while (start > 0 && diffs[start] === diffs[start - 1]) {
        start--
      }
      if (diffs[start] > diffs[start - 1]) {
        // 仅在平顶峰末尾进入此分支，索引严格递增。
        maxima.push(Math.floor((start + i) / 2))
      }
    }
  }

  return maxima
}

/**
 * 基于 Prominence 的峰值检测
 * @param diffs 差异值数组
 * @param config 配置参数
 * @returns 检测到的峰值信息数组
 */
async function detectPeaksWithProminence(
  diffs: number[],
  config: PeakDetectionConfig,
  signal?: AbortSignal,
): Promise<PeakInfo[]> {
  signal?.throwIfAborted()
  let resumeAt = performance.now()
  const minProminence = config.minProminence ?? 0.03
  const minHeight = config.minHeight ?? 0.02
  const minDistance = config.minDistance ?? 1

  // 1. 找到所有局部极大值
  const localMaxima = findLocalMaxima(diffs)

  // 2. 计算每个极大值的 prominence
  const peaks: PeakInfo[] = []

  for (const idx of localMaxima) {
    if (performance.now() - resumeAt >= 16) {
      await yieldToMain(signal)
      resumeAt = performance.now()
    }
    const value = diffs[idx]

    // 过滤低于最小高度的点
    if (value < minHeight) {
      continue
    }

    const { prominence, leftBase, rightBase } = calculateProminence(diffs, idx)

    // 过滤低于最小 prominence 的点
    if (prominence >= minProminence) {
      peaks.push({
        index: idx,
        value,
        prominence,
        leftBase,
        rightBase,
      })
    }
  }

  // 3. 按 prominence 降序排序，应用最小距离约束
  peaks.sort((a, b) => b.prominence - a.prominence)

  const selectedPeaks: PeakInfo[] = []
  const usedIndices = new Set<number>()

  for (const peak of peaks) {
    if (performance.now() - resumeAt >= 16) {
      await yieldToMain(signal)
      resumeAt = performance.now()
    }
    // 检查是否与已选峰值距离过近
    let tooClose = false
    for (const used of usedIndices) {
      if (Math.abs(peak.index - used) < minDistance) {
        tooClose = true
        break
      }
    }

    if (!tooClose) {
      selectedPeaks.push(peak)
      usedIndices.add(peak.index)
    }
  }

  // 按索引排序返回
  return selectedPeaks.sort((a, b) => a.index - b.index)
}

export async function detectSceneAdv(
  range: UnifiedTimeRange,
  file: File,
  config: SceneDetectorAdvConfig = {},
): Promise<number[]> {
  config.signal?.throwIfAborted()
  const { peakDetection = {}, maxSize = 600, signal } = config
  const { timelineStartTime, timelineEndTime } = range
  const total = timelineEndTime - timelineStartTime
  const report = (current: number) => {
    config.onProgress?.(current, total)
    signal?.throwIfAborted()
  }
  const diffs: number[] = []
  const frameNumbers: number[] = []
  let previous: Float32Array | undefined
  let canvas: OffscreenCanvas | undefined
  try {
    report(0)
    for await (const { index, frame } of sceneFrames(file, range, signal)) {
      if (!frame) continue
      canvas ??= new OffscreenCanvas(1, 1)
      // HSV 直方图仅计数，旋转不影响结果。
      const hist = calculateColorHistogram(frame, canvas, maxSize)
      if (previous) {
        diffs.push(calculateHistogramDiff(previous, hist))
        frameNumbers.push(index)
      }
      previous = hist
      const offset = index - timelineStartTime
      if (offset > 0 && offset % 30 === 0) report(offset)
    }
    report(total)
    const peaks = await detectPeaksWithProminence(diffs, peakDetection, signal)
    signal?.throwIfAborted()
    return peaks.map((peak) => frameNumbers[peak.index])
  } finally {
    if (canvas) canvas.width = canvas.height = 0
  }
}

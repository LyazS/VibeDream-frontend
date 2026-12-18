export type MaskDirection = 'backward' | 'forward' | 'both'

export interface MaskRange {
  /** 半开区间 [start, end)。写入时，初始化模型的帧可以在区间外。 */
  start: number
  end: number
  anchor: number
}

export interface MaskPass extends MaskRange {
  reverse: boolean
}

export function portraitPasses(
  direction: MaskDirection,
  start: number,
  end: number,
  anchor: number,
): MaskPass[] {
  if (anchor < start || anchor >= end) return []
  const forward = { start: anchor, end, anchor, reverse: false }
  const backward = { start, end: anchor + 1, anchor, reverse: true }
  if (direction === 'forward' || (direction === 'both' && anchor === start)) return [forward]
  if (direction === 'backward' || anchor === end - 1) return [backward]
  // 两次都从播放头重置模型。起点只写一次，停止时已生成的区间始终连续。
  return [forward, { ...backward, end: anchor }]
}

/** anchors 已按素材帧排序、去重并裁到片段范围。播放头在首个确认帧之前时也能向前补齐。 */
export function objectRange(
  anchors: readonly number[],
  frame: number,
  start: number,
  end: number,
): MaskRange | undefined {
  if (!anchors.length || frame < start || frame >= end) return
  const next = anchors.findIndex((i) => i > frame)
  const at = next < 0 ? anchors.length - 1 : Math.max(0, next - 1)
  return {
    start: at > 0 ? anchors[at - 1] + 1 : start,
    anchor: anchors[at],
    end: anchors[at + 1] ?? end,
  }
}

/** 两侧都用确认帧的标注重置模型，但不重写确认帧自身或相邻确认帧。 */
export function objectPasses(
  direction: MaskDirection,
  { start, anchor, end }: MaskRange,
): MaskPass[] {
  const passes: MaskPass[] = []
  if (direction !== 'backward' && anchor + 1 < end)
    passes.push({ start: anchor + 1, end, anchor, reverse: false })
  if (direction !== 'forward' && start < anchor)
    passes.push({ start, end: anchor, anchor, reverse: true })
  return passes
}

/** 双向自选主体的两段之间隔着确认帧，进度条不能覆盖它。 */
export function processedRanges(passes: readonly MaskPass[], generated: number) {
  const spans: { start: number; end: number }[] = []
  for (const { start, end, reverse } of passes) {
    if (generated <= 0) break
    const size = Math.min(end - start, generated)
    spans.push(reverse ? { start: end - size, end } : { start, end: start + size })
    generated -= size
  }
  return spans
}

/** 视频解码器按正序读取，按块倒放。内存开销与素材时长无关。 */
export async function* reverseBatches<T>(
  start: number,
  end: number,
  bytesPerFrame: number,
  read: (start: number, end: number) => AsyncIterable<T>,
  signal: AbortSignal,
  release?: (item: T) => void,
) {
  const size = Math.max(1, Math.min(30, Math.floor((48 * 1024 * 1024) / bytesPerFrame)))
  for (let high = end; high > start; ) {
    const low = Math.max(start, high - size)
    const batch: T[] = []
    try {
      for await (const item of read(low, high)) {
        batch.push(item)
        signal.throwIfAborted()
      }
      if (batch.length !== high - low) throw new Error('倒序读取缺帧')
      while (batch.length) {
        signal.throwIfAborted()
        yield batch[batch.length - 1]
        const item = batch.pop()!
        release?.(item)
      }
    } finally {
      // 中途停下时，当前借出的帧和还没消费的帧都属于本批次。
      if (release) batch.forEach(release)
    }
    high = low
  }
}

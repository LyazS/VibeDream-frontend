import { abortable } from '@/core/utils/abortable'
import type { TimelineClipRuntime } from '@/core/timelineitem/runtime/TimelineClipRuntime'
import type { TrackSource } from './track'

export function drawUpright(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  source: TrackSource,
  frame: VideoFrame,
) {
  const { width, height, rotation } = source
  if (!rotation) return ctx.drawImage(frame, 0, 0, width, height)
  const w = rotation % 180 ? height : width
  const h = rotation % 180 ? width : height
  ctx.save()
  try {
    ctx.translate(width / 2, height / 2)
    ctx.rotate((rotation * Math.PI) / 180)
    ctx.drawImage(frame, -w / 2, -h / 2, w, h)
  } finally {
    ctx.restore()
  }
}

/** Borrow each frame until the next iteration. Decode reverse batches forward,
 * retaining only bounded VideoFrame handles, never full-resolution RGBA arrays. */
export async function* readFrames(
  runtime: TimelineClipRuntime,
  source: TrackSource,
  start: number,
  last: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const reverse = start > last
  const step = reverse ? -1 : 1
  const budget = Math.floor((48 * 1024 * 1024) / (source.width * source.height * 4))
  const size = reverse ? Math.max(1, Math.min(12, budget)) : 240
  const length = Math.abs(last - start) + 1
  const reader = runtime.clone()
  const pending: { index: number; image: VideoFrame }[] = []
  try {
    for (let offset = 0; offset < length; offset += size) {
      const batch = Array.from(
        { length: Math.min(size, length - offset) },
        (_, i) => start + step * (offset + i),
      )
      if (reverse) batch.reverse()
      let read = 0
      const iterator = reader.iterateVisualFrames(batch, { signal })
      try {
        while (true) {
          signal.throwIfAborted()
          const result = await abortable(iterator.next(), signal)
          if (result.done) break
          const { clipFrame, videoFrame, clockwiseRotation } = result.value
          signal.throwIfAborted()
          if (!videoFrame || clockwiseRotation !== source.rotation || clipFrame !== batch[read++])
            throw new Error('Missing or changed video sample')
          if (reverse) pending.push({ index: clipFrame, image: videoFrame.clone() })
          else yield { index: clipFrame, image: videoFrame }
        }
      } finally {
        // 帧是借用的，迭代器负责关闭。取消时不等不可打断的 next 返回。
        const closing = iterator.return()
        if (signal.aborted) void closing.catch((error) => console.warn('关闭帧源失败', error))
        else await closing
      }
      if (read !== batch.length) throw new Error('Incomplete video samples')
      while (pending.length) {
        signal.throwIfAborted()
        const frame = pending.pop()!
        try {
          yield frame
        } finally {
          frame.image.close()
        }
      }
    }
  } finally {
    for (const frame of pending) frame.image.close()
    await reader.dispose()
  }
}

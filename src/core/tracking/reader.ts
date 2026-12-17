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
      for await (const { clipFrame, videoFrame, clockwiseRotation } of reader.iterateVisualFrames(
        batch,
        { signal },
      )) {
        signal.throwIfAborted()
        if (!videoFrame || clockwiseRotation !== source.rotation || clipFrame !== batch[read++])
          throw new Error('Missing or changed video sample')
        if (reverse) pending.push({ index: clipFrame, image: videoFrame.clone() })
        else yield { index: clipFrame, image: videoFrame }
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

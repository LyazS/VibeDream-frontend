import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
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

// Packet order is decode order (notably with B frames). Keep the original
// timestamp origin used by the timeline, even if the first PTS is nonzero.
export async function sourceTimes(media: BunnyMedia, signal?: AbortSignal) {
  const pts: number[] = []
  let last = -Infinity
  let end = 0
  for await (const packet of await media.videoPacketMetadata()) {
    signal?.throwIfAborted()
    pts.push(Math.round(packet.timestamp * 1e6))
    if (packet.timestamp > last) {
      last = packet.timestamp
      end = last + packet.duration
    }
  }
  const times = new Float64Array(pts.length + 1)
  times.set(pts)
  times.subarray(0, pts.length).sort()
  times[pts.length] = Math.round((end > last ? end : media.duration) * 1e6)
  if (!pts.length || times.some((t, i) => !Number.isSafeInteger(t) || (i > 0 && t <= times[i - 1])))
    throw new Error('无效的视频帧时间戳')
  return times
}

/** Frames are borrowed until the next iteration. Decode reverse batches
 * forward and keep only bounded VideoFrame handles. */
export async function* readFrames(
  media: BunnyMedia,
  times: Float64Array,
  start: number,
  last: number,
  signal: AbortSignal,
) {
  const samples = media.videoSamplesFunc()
  if (!samples || Math.min(start, last) < 0 || Math.max(start, last) >= times.length - 1)
    throw new Error('Invalid source frame range')
  const reverse = start > last
  const budget = Math.floor((48 * 1024 * 1024) / (media.width * media.height * 4))
  const size = Math.max(1, Math.min(12, budget))
  const pending: { index: number; image: VideoFrame }[] = []
  try {
    for (let high = Math.max(start, last); high >= Math.min(start, last); ) {
      signal.throwIfAborted()
      const low = reverse ? Math.max(last, high - size + 1) : start
      let next = low
      // Seek just inside the requested frame so rounded microseconds cannot
      // select its predecessor. Stop on count, including the very last frame.
      for await (const sample of samples((times[low] + 0.5) / 1e6)) {
        if (!sample) throw new Error('Missing video sample')
        let image: VideoFrame
        try {
          signal.throwIfAborted()
          if (Math.round(sample.timestamp * 1e6) !== times[next])
            throw new Error('Unexpected video PTS')
          image = sample.toVideoFrame()
        } finally {
          sample.close()
        }
        const frame = { index: next++, image }
        if (reverse) pending.push(frame)
        else {
          try {
            yield frame
          } finally {
            image.close()
          }
        }
        if (next > high) break
      }
      if (next !== high + 1) throw new Error('Incomplete video samples')
      while (pending.length) {
        signal.throwIfAborted()
        const frame = pending.pop()!
        try {
          yield frame
        } finally {
          frame.image.close()
        }
      }
      high = low - 1
    }
  } finally {
    for (const frame of pending) frame.image.close()
  }
}

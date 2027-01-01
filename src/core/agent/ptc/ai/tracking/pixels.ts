import { drawUpright } from './reader'
import type { TrackSource } from './track'

/** Reuse one staging surface per worker. Keep integer source coordinates here:
 * TGTrack's exact resize, padding and rounding still happen in cropRgb. */
export function createPixelReader(source: TrackSource) {
  const { width, height } = source
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas unavailable')

  return (frame: VideoFrame) => {
    let cached: { pixels: ImageData; left: number; top: number } | undefined
    const region = (x: number, y: number, size: number) => {
      const left = Math.max(x, 0)
      const top = Math.max(y, 0)
      const right = Math.min(x + size, width)
      const bottom = Math.min(y + size, height)
      // A high-confidence frame usually updates its template from the same search crop.
      if (
        cached &&
        left >= cached.left &&
        top >= cached.top &&
        right <= cached.left + cached.pixels.width &&
        bottom <= cached.top + cached.pixels.height
      )
        return cached
      if (right <= left || bottom <= top) throw new Error('Empty tracking crop')
      ctx.save()
      try {
        ctx.beginPath()
        ctx.rect(left, top, right - left, bottom - top)
        ctx.clip()
        ctx.clearRect(left, top, right - left, bottom - top)
        drawUpright(ctx, source, frame)
      } finally {
        ctx.restore()
      }
      cached = { pixels: ctx.getImageData(left, top, right - left, bottom - top), left, top }
      return cached
    }
    return { width, height, region }
  }
}

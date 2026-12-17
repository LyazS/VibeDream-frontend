import { TrackingClient } from '@/core/tracking/client'
import { createPixelReader } from '@/core/tracking/pixels'
import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { sourceTimes, readFrames, drawUpright } from '@/core/tracking/reader'
import type { TrackSource } from '@/core/tracking/track'

// Compare against full upright pixels, including odd crop origins and both padded edges.
function checkCrops(source: TrackSource) {
  const input = new OffscreenCanvas(source.width, source.height)
  const context = input.getContext('2d')!
  const pattern = context.createImageData(input.width, input.height)
  for (let i = 0; i < pattern.data.length; i++) pattern.data[i] = i % 4 === 3 ? 255 : i % 251
  context.putImageData(pattern, 0, 0)
  const frame = new VideoFrame(input, { timestamp: 0 })
  let crops = 0
  try {
    for (const rotation of [0, 90, 180, 270]) {
      const width = rotation % 180 ? input.height : input.width
      const height = rotation % 180 ? input.width : input.height
      const upright = { ...source, width, height, rotation }
      const full = new OffscreenCanvas(width, height).getContext('2d')!
      drawUpright(full, upright, frame)
      const reader = createPixelReader(upright)
      for (const [x, y] of [
        [-3, -5],
        [9, 11],
        [width - 7, height - 8],
      ]) {
        const image = reader(frame)
        const region = image.region(x, y, 17)
        const { pixels, left, top } = region
        const expected = full.getImageData(left, top, pixels.width, pixels.height)
        if (
          pixels.width > 17 ||
          pixels.height > 17 ||
          pixels.data.some((v, i) => v !== expected.data[i])
        )
          throw Error('Unexpected crop at ' + [rotation, x, y])
        if (image.region(left, top, 4) !== region) throw Error('Template crop was not reused')
        crops++
      }
    }
  } finally {
    frame.close()
  }
  return crops
}

export async function checkTrackingWorker() {
  const blob = await (await fetch('/test/browser/fixtures/red.webm')).blob()
  const file = new File([blob], 'red.webm', { type: 'video/webm' })
  const source = { width: 64, height: 48, rotation: 0 }
  const media = new BunnyMedia(file)
  const times = await sourceTimes(media)
  await media.dispose()
  const client = new TrackingClient({ file, times, source, clip: { start: 4, end: 24 } })
  const frames: number[] = []
  const previews: VideoFrame[] = []
  try {
    for (const pivot of [4, 18]) {
      await client.run(
        {
          type: 'track',
          tier: 'tgtrack-s224',
          pivot,
          span: { start: pivot, end: pivot + 1 },
          seed: { box: [4, 4, 12, 12], score: 1, confirmed: true },
        },
        new AbortController().signal,
        (event) => {
          if (event.type !== 'batch') return
          if (!event.preview || event.preview.displayWidth !== 64)
            throw Error('Missing worker preview')
          frames.push(...event.results.map((result) => result.index))
          previews.push(event.preview)
        },
      )
    }
  } finally {
    client.dispose()
  }
  return {
    frames,
    previewsClosed: previews.every((frame) => frame.displayWidth === 0),
    crops: checkCrops(source),
  }
}

// Deterministic interruption without a model download. One final completed
// frame arrives after Stop, as it can when the worker drains its batch.
export function simulateTrackingUntilStop() {
  TrackingClient.prototype.run = async (job, signal, update) => {
    if (job.type === 'segment') {
      return { box: [8, 6, 12, 12], mask: new ImageData(64, 48) }
    }
    if (job.span.start !== job.pivot || job.pivot + 2 >= job.span.end)
      throw Error('Expected a forward sweep from the displayed frame')
    const canvas = new OffscreenCanvas(64, 48)
    const context = canvas.getContext('2d')!
    context.fillStyle = 'red'
    context.fillRect(0, 0, canvas.width, canvas.height)
    const send = (offset: number) => {
      const preview = new VideoFrame(canvas, { timestamp: offset })
      try {
        const frame = offset ? { box: job.seed.box, score: 0.9 } : job.seed
        update({ type: 'batch', preview, results: [{ index: job.pivot + offset, frame }] })
      } finally {
        preview.close()
      }
    }
    send(0)
    send(1)
    await new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    )
    send(2)
    signal.throwIfAborted()
    return undefined
  }
}

// H.264 fixtures use B frames in the constant-rate clips. The other two
// contain the same three frames, shifted by 250 ms in the second file.
export async function checkSourceClock(name: string) {
  const { runTracking } = await import('@/core/tracking/run')
  const { encodeTrack, indexTrackData } = await import('@/core/tracking/binary')
  const blob = await (await fetch('/test/browser/fixtures/track-' + name + '.mp4')).blob()
  const media = new BunnyMedia(new File([blob], name + '.mp4', { type: 'video/mp4' }))
  try {
    const times = await sourceTimes(media)
    const end = times.length - 1
    const signal = new AbortController().signal
    const counts = []
    const geometry = (pts: number): import('@/core/tracking/track').Box => {
      const ms = (pts - times[0]) / 1000
      return [ms <= 40 ? ms : 40 + 2 * (ms - 40), 0, 10, 10]
    }
    for (const pivot of [0, end - 1]) {
      const order: number[] = []
      const frames: import('@/core/tracking/track').Frames = {}
      await runTracking<VideoFrame>({
        signal,
        pivot,
        span: { start: 0, end },
        seed: { box: geometry(times[pivot]), score: 1, confirmed: true },
        read: (first, last) => readFrames(media, times, first, last, signal),
        onFrame: () => {},
        createTracker: async () => ({
          initialize: () => {},
          track: async (image) => ({ box: geometry(image.timestamp), score: 1 }),
        }),
        progress(index, image, frame) {
          if (Math.abs(image.timestamp - times[index]) > 1)
            throw Error('Wrong display frame ' + index)
          if (index !== (pivot ? end - order.length - 1 : order.length))
            throw Error('Skipped frame ' + index)
          order.push(index)
          frames[index] = frame
        },
      })
      const { blob, stats } = encodeTrack(frames, times)
      const index = indexTrackData(await blob.arrayBuffer(), stats)
      if (Object.keys(index.read(times).frames).length !== end) throw Error('Lost source frame')
      if (end === 3 && index.sampleAt(times[0] + 70000)?.[0] !== 100)
        throw Error('Incorrect VFR interpolation')
      counts.push(stats.count)
    }
    const mid = Math.floor(end / 2)
    for await (const { image } of readFrames(media, times, mid, mid, signal)) {
      if (Math.abs(image.timestamp - times[mid]) > 1) throw Error('Wrong seek')
    }
    return { counts, times: end === 3 ? [...times] : [times[0], times[end]] }
  } finally {
    await media.dispose()
  }
}

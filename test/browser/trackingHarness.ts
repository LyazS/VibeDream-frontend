import { runSubjectJob } from '@/core/tracking/client'
import { createPixelReader } from '@/core/tracking/pixels'
import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { MediaBunnyTimelineClipRuntime } from '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
import { drawUpright, readFrames } from '@/core/tracking/reader'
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
  const frames: number[] = []
  for (const pivot of [4, 18]) {
    const samples = await runSubjectJob(
      {
        type: 'track',
        file,
        source,
        tier: 'tgtrack-s224',
        pivot,
        span: { start: pivot, end: pivot + 1 },
        box: [4, 4, 12, 12],
      },
      new AbortController().signal,
      () => {},
    )
    if (!samples || typeof samples[0] !== 'object') throw Error('No tracking samples')
    frames.push(samples[0].frame)
  }
  return { frames, crops: checkCrops(source) }
}

export async function checkTrackingClock(name: string, start: number) {
  const blob = await (await fetch('/test/browser/fixtures/track-' + name + '.mp4')).blob()
  const media = new BunnyMedia(new File([blob], name + '.mp4', { type: 'video/mp4' }))
  try {
    await media.ready
    const end = Number(media.durationN)
    const source = { width: media.width, height: media.height, rotation: media.clockwiseRotation }
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: start,
      timelineEndTime: end,
      clipStartTime: start,
      clipEndTime: end,
    })
    const signal = new AbortController().signal
    const samples: number[] = []
    try {
      for await (const { index, image } of readFrames(runtime, source, start, end - 1, signal)) {
        if (index !== start + samples.length) throw Error('Skipped tracking frame ' + index)
        samples.push(image.timestamp)
      }
      for await (const { index, image } of readFrames(runtime, source, end - 1, start, signal)) {
        if (image.timestamp !== samples[index - start]) throw Error('Wrong reverse frame ' + index)
      }
      return samples
    } finally {
      await runtime.dispose()
    }
  } finally {
    await media.dispose()
  }
}

import { sceneFrames } from '@/core/agent/ptc/ai/scenes/frames'
import { runSubjectJob } from '@/core/agent/ptc/ai/tracking/client'
import { createPixelReader } from '@/core/agent/ptc/ai/tracking/pixels'
import { readFrame } from '@/core/asset/files/pixels'
import { readLumaPlane } from '@/core/segmentation/frames'
import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { drawUpright, readFrames } from '@/core/agent/ptc/ai/tracking/reader'
import type { TrackSource } from '@/core/agent/ptc/ai/tracking/track'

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
        file,
        source,
        tier: 'tgtrack-s224',
        pivot,
        span: { start: pivot, end: pivot + 1 },
        box: [4, 4, 12, 12],
      },
      { signal: new AbortController().signal },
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
    if (media.isWriterVideo) throw Error('ordinary video misidentified as writer output')
    const asset = {
      mediaStatus: 'ready',
      duration: end,
      runtime: {
        bunny: { originalWidth: media.width, originalHeight: media.height, bunnyMedia: media },
      },
    } as Parameters<typeof readFrame>[0]
    const samples = await compareSourceFrames(asset, start)
    await compareSceneFrames(media, start, end, end - start)
    if (name === '60') await compareSceneFrames(media, 9, 81, 144)
    if (name === '24') await compareSceneFrames(media, 12, 187, 87)
    const source = { width: media.width, height: media.height, rotation: media.clockwiseRotation }
    const signal = new AbortController().signal
    for await (const { index, image } of readFrames(media, source, end - 1, start, signal)) {
      if (image.timestamp !== samples[index - start]) throw Error('Wrong reverse frame ' + index)
    }
    return samples
  } finally {
    await media.dispose()
  }
}

// 同一源帧分别走 media.readVisual 和分析流实际使用的解码、绘制路径。
export async function compareSourceFrames(asset: Parameters<typeof readFrame>[0], start: number) {
  const media = asset.runtime.bunny!.bunnyMedia!
  const { width, height, clockwiseRotation: rotation } = media
  const source = { width, height, rotation }
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!
  const signal = new AbortController().signal
  const samples: number[] = []
  const end = Number(media.durationN)
  for await (const { index, image } of readFrames(media, source, start, end - 1, signal)) {
    if (index !== start + samples.length) throw Error('Skipped tracking frame ' + index)
    samples.push(image.timestamp)
    drawUpright(ctx, source, image)
    const expected = ctx.getImageData(0, 0, width, height).data
    const frame = await readFrame(asset, index, 128 * 1024 ** 2)
    if (frame.data.length !== expected.length || expected.some((x, i) => frame.data[i] !== x))
      throw Error('RGBA pixels differ at frame ' + index)
    if (media.isWriterVideo || index === start + 2) {
      const { alpha } = await readLumaPlane(image)
      const gray = await readFrame(asset, index, 128 * 1024 ** 2, 'gray8')
      if (gray.data.length !== alpha.length || alpha.some((x, i) => gray.data[i] !== x))
        throw Error('Gray8 pixels differ at frame ' + index)
    }
  }
  return samples
}

// 独立逐点解码作为对照，覆盖分批边界、裁切、变速与 WebM 帧中点。
export async function compareSceneFrames(
  media: BunnyMedia,
  from: number,
  to: number,
  length: number,
) {
  const first = 19
  const range = {
    timelineStartTime: first,
    timelineEndTime: first + length,
    clipStartTime: from,
    clipEndTime: to,
  }
  const get = media.videoGetSample()!
  const { width, height } = media
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!
  const pixels = (frame: VideoFrame) => {
    ctx.drawImage(frame, 0, 0, width, height)
    return ctx.getImageData(0, 0, width, height).data
  }
  let count = 0
  for await (const { index, frame, rotation } of sceneFrames(media.getOriFile(), range)) {
    const source = media.isWriterVideo
      ? from + Math.floor((count * (to - from)) / length) + 0.5
      : from + (count / length) * (to - from)
    const sample = await get(source / 30)
    let expected: VideoFrame | undefined
    try {
      expected = sample?.toVideoFrame()
      if (
        index !== first + count ||
        rotation !== media.clockwiseRotation ||
        !frame ||
        !expected ||
        frame.timestamp !== expected.timestamp
      )
        throw Error('Wrong scene sample ' + index)
      const actual = pixels(frame)
      if (pixels(expected).some((v, i) => v !== actual[i]))
        throw Error('Wrong scene pixels ' + index)
    } finally {
      expected?.close()
      sample?.close()
    }
    count++
  }
  if (count !== length) throw Error('Incomplete scene frames')
}

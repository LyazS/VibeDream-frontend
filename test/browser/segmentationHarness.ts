export async function checkSourceTimes() {
  const { BunnyMedia } = await import('@/core/mediabunny/bunny-media')
  const { MediaBunnyTimelineClipRuntime } = await import(
    '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
  )
  for (const name of ['24', '30', '60', 'vfr', 'offset']) {
    const res = await fetch('/test/browser/fixtures/track-' + name + '.mp4')
    const media = new BunnyMedia(new File([await res.blob()], name + '.mp4', { type: 'video/mp4' }))
    await media.ready
    const { start, end } = await media.getVideoDisplayRange()
    if (name === 'offset' && !start) throw Error('expected non-zero first timestamp')
    const from = Math.ceil(start * 30 - 1e-6),
      to = Math.ceil(end * 30 - 1e-6)
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: 0,
      timelineEndTime: to - from,
      clipStartTime: from,
      clipEndTime: to,
    })
    try {
      const indices = [from, from + 1, from + 2, Math.floor((from + to) / 2), to - 1]
      const get = media.videoGetSample()!
      let count = 0
      for await (const { clipFrame, videoFrame } of runtime.iterateVisualFrames(indices)) {
        const sample = await get(clipFrame / 30)
        try {
          if (
            !videoFrame ||
            !sample ||
            Math.abs(videoFrame.timestamp - sample.timestamp * 1e6) > 1 ||
            clipFrame !== indices[count++]
          )
            throw Error(name + ' source time mismatch at ' + clipFrame)
        } finally {
          sample?.close()
        }
      }
      if (count !== indices.length) throw Error(name + ' source frame missing')
    } finally {
      await runtime.dispose()
      await media.dispose()
    }
  }
}

/** 用逐帧绘制的真实视频驱动正式分割流，覆盖 Worker 中的解码和时序传播。 */
export async function maskVideo(
  canvas: HTMLCanvasElement,
  count: number,
  draw?: (index: number) => void | Promise<void>,
) {
  const { Output, WebMOutputFormat, BufferTarget, CanvasSource } = await import('mediabunny')
  const target = new BufferTarget()
  const output = new Output({ format: new WebMOutputFormat(), target })
  const source = new CanvasSource(canvas, { codec: 'vp9', bitrate: 8_000_000 })
  output.addVideoTrack(source, { frameRate: 30 })
  await output.start()
  for (let i = 0; i < count; i++) {
    await draw?.(i)
    await source.add(i / 30, 1 / 30)
  }
  source.close()
  await output.finalize()
  const { width, height } = canvas
  return {
    file: new File([target.buffer!], 'sample.webm', { type: 'video/webm' }),
    source: { width, height, rotation: 0 },
    range: { width, height, start: 0, stop: count },
  }
}

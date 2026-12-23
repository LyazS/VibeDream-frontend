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

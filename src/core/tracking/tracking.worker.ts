import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { MediaBunnyTimelineClipRuntime } from '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
import type { OnnxModelLoadOptions } from '@/core/onnx'
import { loadTrackingModel } from './models'
import { createPixelReader } from './pixels'
import { readFrames } from './reader'
import { runTracking } from './run'
import { selectSubjectBox } from './segment'
import { SubjectTracker } from './tracker'
import { rgba } from '@/core/asset/files/pixels'
import type { TrackingJob, TrackingReply } from './workerProtocol'

function send(message: TrackingReply) {
  self.postMessage(message)
}

async function execute(job: TrackingJob) {
  const signal = new AbortController().signal
  let lastPercent = -1
  function progress(value: number) {
    const percent = Math.round(value)
    if (percent <= lastPercent) return
    lastPercent = percent
    send({ type: 'progress', percent })
  }
  const options: OnnxModelLoadOptions = {
    signal,
    onProgress(info) {
      if (info.stage === 'downloading-model')
        progress((info.progress ?? 0) * (job.type === 'segment' ? 80 : 10))
    },
  }
  if (job.type === 'segment') {
    const { image, points } = job
    const frame = new ImageData(rgba(image, 640 * 1024 ** 2), image.width, image.height)
    return selectSubjectBox(
      await loadTrackingModel('sam2.1-hiera-tiny-encoder', options),
      await loadTrackingModel('sam2.1-hiera-tiny-decoder', options),
      frame,
      points,
    )
  }

  const { file, source, span, pivot, box, tier } = job
  const media = new BunnyMedia(file)
  try {
    await media.ready
    if (
      media.width !== source.width ||
      media.height !== source.height ||
      media.clockwiseRotation !== source.rotation
    )
      throw new Error('Tracking decoder dimensions or rotation changed')
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: span.start,
      timelineEndTime: span.end,
      clipStartTime: span.start,
      clipEndTime: span.end,
    })
    const pixels = createPixelReader(source)
    let completed = 0
    try {
      const rows = await runTracking<VideoFrame>({
        pivot,
        span,
        stopBelow: job.stopBelow,
        seed: { box, score: 1 },
        signal,
        read: (first, last) => readFrames(runtime, source, first, last, signal),
        async createTracker() {
          const tracker = new SubjectTracker(await loadTrackingModel(tier, options))
          return {
            initialize: (frame, box) => tracker.initialize(pixels(frame), box),
            track: (frame) => tracker.track(pixels(frame)),
          }
        },
        progress() {
          progress(10 + (90 * ++completed) / (span.end - span.start))
        },
      })
      progress(100)
      return rows
    } finally {
      await runtime.dispose()
    }
  } finally {
    await media.dispose()
  }
}

self.onmessage = async ({ data }: MessageEvent<TrackingJob>) => {
  try {
    send({ type: 'done', result: await execute(data) })
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}

import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import type { OnnxModelLoadOptions } from '@/core/agent/ptc/ai/onnx'
import { loadTrackingModel } from './models'
import { createPixelReader } from './pixels'
import { readFrames } from './reader'
import { runTracking } from './run'
import { SubjectTracker } from './tracker'
import type { TrackingJob } from './workerProtocol'

export async function analyzeTracking(job: TrackingJob, report: (percent: number) => void) {
  const signal = new AbortController().signal
  let lastPercent = -1
  function progress(value: number) {
    const percent = Math.round(value)
    if (percent <= lastPercent) return
    lastPercent = percent
    report(percent)
  }
  const options: OnnxModelLoadOptions = {
    signal,
    onProgress(info) {
      if (info.stage === 'downloading-model') progress((info.progress ?? 0) * 10)
    },
  }
  const { file, source, span, pivot, box, tier } = job
  const media = new BunnyMedia(file)
  try {
    await media.ready
    const pixels = createPixelReader(source)
    let completed = 0
    const rows = await runTracking<VideoFrame>({
      pivot,
      span,
      stopBelow: job.stopBelow,
      seed: { box, score: 1 },
      signal,
      read: (first, last) => readFrames(media, source, first, last, signal),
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
    await media.dispose()
  }
}

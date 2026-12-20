import { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { MediaBunnyTimelineClipRuntime } from '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
import type { OnnxModelLoadOptions } from '@/core/onnx'
import { loadTrackingModel } from './models'
import { createPixelReader } from './pixels'
import { readFrames } from './reader'
import { runTracking } from './run'
import { Segmenter } from './segment'
import { SubjectTracker } from './tracker'
import type {
  TrackingBatch,
  TrackingInput,
  TrackingJob,
  TrackingReply,
  TrackingRequest,
} from './workerProtocol'

function send(message: TrackingReply, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer })
}

async function openSource({ file, source, clip }: TrackingInput) {
  const media = new BunnyMedia(file)
  try {
    await media.ready
    if (
      media.width !== source.width ||
      media.height !== source.height ||
      media.clockwiseRotation !== source.rotation
    )
      throw new Error('Tracking decoder dimensions or rotation do not match the preview')
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: clip.start,
      timelineEndTime: clip.end,
      clipStartTime: clip.start,
      clipEndTime: clip.end,
    })
    return { runtime, source, pixels: createPixelReader(source) }
  } catch (error) {
    await media.dispose()
    throw error
  }
}

let input: TrackingInput
let opened: Awaited<ReturnType<typeof openSource>> | undefined
let task: AbortController | undefined
let sam: Segmenter | undefined
let selected: { index: number; image: ImageData } | undefined
let previewPending = false

// Buffered decode and synchronous WASM can run for many microtasks in a row.
// Give queued cancellation/paint acknowledgements a turn at preview cadence.
const tasks = new MessageChannel()
function yieldForMessages() {
  return new Promise<void>((resolve) => {
    tasks.port1.onmessage = () => resolve()
    tasks.port2.postMessage(null)
  })
}

async function execute(job: TrackingJob, signal: AbortSignal) {
  let position = job.type === 'track' ? job.pivot : job.index
  let lastPercent: number | undefined
  const options: OnnxModelLoadOptions = {
    signal,
    onProgress(info) {
      const percent =
        info.stage === 'downloading-model' ? Math.round(100 * (info.progress ?? 0)) : undefined
      if (signal.aborted || percent === lastPercent) return
      lastPercent = percent
      send({ type: 'loading', percent })
    },
  }
  let results: TrackingBatch['results'] = []
  let lastSent = -Infinity
  function flush(image?: VideoFrame) {
    if (!results.length) return
    // Never queue a second full-resolution frame while the UI is still painting.
    const preview = !previewPending ? image?.clone() : undefined
    try {
      send({ type: 'batch', results, preview }, preview ? [preview] : [])
      if (preview) previewPending = true
      results = []
      lastSent = performance.now()
    } catch (error) {
      preview?.close()
      throw error
    }
  }
  try {
    const { runtime, source, pixels } = (opened ??= await openSource(input))
    signal.throwIfAborted()
    const read = (first: number, last: number) => {
      if (Math.min(first, last) < input.clip.start || Math.max(first, last) >= input.clip.end)
        throw new RangeError('Invalid source frame range')
      return readFrames(runtime, source, first, last, signal)
    }
    if (job.type === 'segment') {
      if (selected?.index !== job.index) {
        for await (const { image } of read(job.index, job.index)) {
          selected = {
            index: job.index,
            image: pixels(image).region(0, 0, Math.max(source.width, source.height)).pixels,
          }
        }
      }
      if (selected?.index !== job.index) throw new Error('Missing selection frame')
      sam ??= new Segmenter(
        await loadTrackingModel('sam2.1-hiera-tiny-encoder', options),
        await loadTrackingModel('sam2.1-hiera-tiny-decoder', options),
      )
      send({ type: 'segmenting' })
      const selection = await sam.segment(selected.image, job.points, signal)
      send({ type: 'done', selection }, selection ? [selection.mask.data.buffer] : [])
      return
    }

    selected = undefined
    sam = undefined
    await runTracking<VideoFrame>({
      ...job,
      signal,
      read,
      onFrame(index) {
        position = index
      },
      async createTracker() {
        const tracker = new SubjectTracker(await loadTrackingModel(job.tier, options))
        return {
          initialize: (frame, box) => tracker.initialize(pixels(frame), box),
          track: (frame) => tracker.track(pixels(frame)),
        }
      },
      async progress(index, image, frame) {
        results.push({ index, frame })
        if (performance.now() - lastSent < 1000 / 30) return
        if (previewPending) await yieldForMessages()
        flush(signal.aborted ? undefined : image)
      },
    })
    flush()
    send({ type: 'done' })
  } catch (error) {
    flush()
    send({
      type: 'error',
      index: position,
      message: error instanceof Error ? error.message : String(error),
    })
  } finally {
    task = undefined
  }
}

self.onmessage = ({ data }: MessageEvent<TrackingRequest>) => {
  switch (data.type) {
    case 'init':
      input = data.input
      break
    case 'painted':
      previewPending = false
      break
    case 'cancel':
      task?.abort()
      break
    case 'start':
      task = new AbortController()
      void execute(data.job, task.signal)
      break
  }
}

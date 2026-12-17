import { onBeforeUnmount, ref, type Ref } from 'vue'
import type {
  TimelineClipRuntime,
  VisualFrame,
} from '@/core/timelineitem/runtime/TimelineClipRuntime'
import { drawUpright, readFrames } from '@/core/tracking/reader'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import type { Span, TrackSource } from '@/core/tracking/track'

export function usePlayback(
  runtime: TimelineClipRuntime,
  source: TrackSource,
  initial: number,
  extent: Span,
  range: Ref<Span>,
) {
  const index = ref(initial)
  const shown = ref<number>()
  const playing = ref(false)
  const failed = ref(false)
  const loading = ref(false)
  let context: CanvasRenderingContext2D | null = null
  let reader: AbortController | undefined
  let animation: number | undefined
  let pending: number | undefined
  let dragging = false

  // The modal's clock is in source frames, even on trimmed or retimed clips.
  const { start: clipStartTime, end: clipEndTime } = extent
  const preview = runtime.clone()
  preview.setTimeRange({
    clipStartTime,
    clipEndTime,
    timelineStartTime: clipStartTime,
    timelineEndTime: clipEndTime,
  })

  function attachCanvas(canvas: HTMLCanvasElement) {
    context = canvas.getContext('2d')
    if (!context) {
      failed.value = true
      return
    }
    void read(initial)
  }

  function cancelRead() {
    reader?.abort()
    reader = undefined
    if (animation !== undefined) cancelAnimationFrame(animation)
    if (dragging) preview.releasePreviewResources()
    animation = undefined
    pending = undefined
    dragging = false
    playing.value = false
    loading.value = false
  }

  function display(frame: number, image: VideoFrame) {
    if (!context) return
    drawUpright(context, source, image)
    shown.value = frame
    index.value = frame
    failed.value = false
  }

  function scrub(frame: number) {
    if (!dragging) {
      cancelRead()
      dragging = true
      loading.value = true
      failed.value = false
    }
    index.value = frame
    if (shown.value === frame) pending = undefined
    if (animation === undefined && shown.value !== frame) animation = requestAnimationFrame(paint)
  }

  function drawSample(sample: VisualFrame | null) {
    if (!context || !sample?.videoSample || sample.clockwiseRotation !== source.rotation) {
      throw new Error('Missing or changed video sample')
    }
    const frame = sample.videoSample.toVideoFrame()
    try {
      drawUpright(context, source, frame)
    } finally {
      frame.close()
    }
    shown.value = sample.frameNumber
  }

  function paint() {
    animation = undefined
    if (!context || !dragging || shown.value === index.value) return
    try {
      // Finish one sample before retargeting. Otherwise continuous reverse
      // dragging can invalidate every in-flight decode before it reaches the screen.
      pending ??= index.value
      const sample = preview.peekVisualFrame(pending)
      if (sample?.frameNumber === pending) {
        drawSample(sample)
        pending = undefined
        if (shown.value === index.value) return
        pending = index.value
        preview.peekVisualFrame(pending)
      }
      animation = requestAnimationFrame(paint)
    } catch {
      // Release still performs an exact seek if preview decoding is unavailable.
      pending = undefined
    }
  }

  async function read(start: number, play = false) {
    cancelRead()
    index.value = start
    if (!play && shown.value === start && !failed.value) return
    const controller = new AbortController()
    reader = controller
    const { signal } = controller
    playing.value = play
    loading.value = true
    failed.value = false
    let clock = 0
    try {
      if (!play) {
        const sample = await preview.waitVisualFrame(start, { signal })
        if (!signal.aborted) drawSample(sample)
        return
      }
      const end = range.value.end - 1
      for await (const sample of readFrames(preview, source, start, end, signal)) {
        if (sample.index === start) clock = performance.now()
        const delay = clock + (1000 * (sample.index - start)) / RENDERER_FPS - performance.now()
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
        if (signal.aborted) return
        loading.value = false
        display(sample.index, sample.image)
      }
    } catch {
      if (!signal.aborted) failed.value = true
    } finally {
      if (!signal.aborted) {
        playing.value = false
        loading.value = false
      }
    }
  }
  function pause() {
    if (loading.value) {
      void read(index.value)
    } else {
      cancelRead()
    }
  }
  onBeforeUnmount(() => {
    cancelRead()
    void preview.dispose()
    context = null
  })
  return {
    index,
    shown,
    playing,
    loading,
    failed,
    attachCanvas,
    display,
    pause,
    read,
    scrub,
  }
}

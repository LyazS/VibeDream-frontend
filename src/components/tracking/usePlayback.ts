import { onBeforeUnmount, ref, type Ref } from 'vue'
import type { BunnyMedia } from '@/core/mediabunny/bunny-media'
import { drawUpright, readFrames } from '@/core/tracking/reader'
import type { Span, TrackSource } from '@/core/tracking/track'

export function usePlayback(
  video: BunnyMedia,
  times: Float64Array,
  source: TrackSource,
  initial: number,
  range: Ref<Span>,
) {
  const index = ref(initial)
  const shown = ref<number>()
  const playing = ref(false)
  const failed = ref(false)
  const loading = ref(false)
  let context: CanvasRenderingContext2D | null = null
  let reader: AbortController | undefined
  let dragging = false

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

  // Coalesce pointer moves while one seek is decoding. Releasing the
  // pointer cancels that loop and performs an exact read of the final PTS.
  async function scrub(frame: number) {
    index.value = frame
    if (dragging) return
    cancelRead()
    dragging = true
    loading.value = true
    const controller = new AbortController()
    reader = controller
    const { signal } = controller
    try {
      while (!signal.aborted && shown.value !== index.value) {
        const target = index.value
        for await (const { image } of readFrames(video, times, target, target, signal)) {
          if (signal.aborted || !context) return
          drawUpright(context, source, image)
          shown.value = target
          failed.value = false
        }
      }
    } catch {
      // Retry on release.
    } finally {
      if (!signal.aborted) dragging = false
    }
  }

  function wait(delay: number, signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(finish, delay)
      function finish() {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      signal.addEventListener('abort', finish, { once: true })
    })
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
      const end = play ? range.value.end - 1 : start
      for await (const sample of readFrames(video, times, start, end, signal)) {
        if (signal.aborted) return
        if (sample.index === start) clock = performance.now()
        const delay = clock + (times[sample.index] - times[start]) / 1000 - performance.now()
        if (delay > 0) await wait(delay, signal)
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

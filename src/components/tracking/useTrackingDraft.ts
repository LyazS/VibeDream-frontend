import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import type { TimelineClipRuntime } from '@/core/timelineitem/runtime/TimelineClipRuntime'
import {
  clipSpan,
  editRange,
  trackExtent,
  summarize,
  trackingRanges,
  type Box,
  type Frames,
  type TrackingDirection,
  type TrackDraft,
  type TrackSource,
  type TrackFrame,
  type Span,
} from '@/core/tracking/track'
import { TrackingClient, TrackingError } from '@/core/tracking/client'
import type { TrackingReply } from '@/core/tracking/workerProtocol'
import type { Sam2PromptPoint } from '@/core/tracking/segment'
import type { Tier } from '@/core/tracking/tiers'
import { usePlayback } from './usePlayback'
import { useTrackingText } from './text'

export interface TrackingEditor {
  track: TrackDraft
  source: TrackSource
  restart: boolean
  runtime: TimelineClipRuntime
  file: File
  initial: number
  save: (draft: TrackDraft) => Promise<boolean>
}

export function useTrackingDraft({ track, source, runtime, file, initial }: TrackingEditor) {
  const t = useTrackingText()
  const bounds = clipSpan(runtime.timeRange)
  const extent = trackExtent(track.frames, bounds)
  const before = ref(false)
  const after = ref(false)
  const clip = computed(() => editRange(bounds, extent, before.value, after.value))
  // Both independent decoders can access the union. Reads and each worker job
  // are bounded by the current selection, without recreating the model session.
  const playback = usePlayback(runtime, source, initial, extent, clip)
  const { index, shown, read, pause, playing, display } = playback
  const client = new TrackingClient({
    file,
    source,
    clip: { start: extent.start, end: extent.end },
  })
  const name = ref(track.name)
  const history = shallowRef([track.frames])
  const cursor = ref(0)
  const original = computed(() => history.value[cursor.value])
  // The first selection and later corrections immediately enter the draft. Keep the snapshot
  // until leaving the frame so refinements and an optional retrack undo together.
  const correction = shallowRef<Frames>()
  const frames = computed(() => correction.value ?? original.value)
  const editing = ref(Object.keys(track.frames).length === 0)
  const tool = ref<'box' | 'point'>('point')
  const tier = ref<Tier>('tgtrack-s224')
  const candidate = ref<Box>()
  const mask = shallowRef<ImageData>()
  const points = ref<Sam2PromptPoint[]>([])
  const busy = ref<'segment' | 'run'>()
  const progress = ref('')
  const error = ref('')
  const retry = shallowRef<() => void>()
  const live = shallowRef<{ span: Span; count: number; frame?: TrackFrame }>()
  const summary = computed(() => summarize(frames.value, clip.value, extent))
  const ranges = computed(() => trackingRanges(clip.value, index.value, summary.value.anchors))
  const hasResults = computed(() => Object.keys(original.value).length > 0)
  const correcting = computed(() => editing.value && hasResults.value)
  const dirty = computed(
    () =>
      cursor.value > 0 ||
      name.value !== track.name ||
      !!correction.value ||
      points.value.length > 0 ||
      busy.value === 'run',
  )
  let task: AbortController | undefined
  let closed = false

  onBeforeUnmount(() => {
    closed = true
    task?.abort()
    client.dispose()
  })

  function clear() {
    correction.value = undefined
    candidate.value = undefined
    points.value = []
    mask.value = undefined
    error.value = ''
    retry.value = undefined
  }
  function seek(i: number, dragging = false) {
    if (busy.value || i < clip.value.start || i >= clip.value.end) return
    if (index.value !== i) finishSelection()
    if (dragging) playback.scrub(i)
    else void read(i)
  }
  function toggleSide(side: 'before' | 'after') {
    if (busy.value) return
    if (playing.value) pause()
    const include = side === 'before' ? before : after
    include.value = !include.value
    // Collapsing while outside the clip preserves a pending manual correction.
    const target = Math.min(clip.value.end - 1, Math.max(clip.value.start, index.value))
    if (target !== index.value) seek(target)
  }
  function play() {
    if (busy.value) return
    if (playing.value) {
      pause()
      return
    }
    finishSelection()
    void read(index.value === clip.value.end - 1 ? clip.value.start : index.value, true)
  }
  function inspect() {
    clear()
    editing.value = !hasResults.value
  }
  function correct() {
    pause()
    clear()
    editing.value = true
    const current = frames.value[index.value]
    candidate.value = current?.box
    tool.value = current ? 'box' : 'point'
  }
  function commit(next: Frames) {
    history.value = [...history.value.slice(0, cursor.value + 1), next]
    cursor.value++
    inspect()
  }
  function finishSelection() {
    if (correction.value) commit(correction.value)
    else clear()
  }
  function undo(delta: number) {
    if (busy.value || playback.loading.value) return
    if (correction.value) {
      if (delta > 0) return
      finishSelection()
    }
    if (!history.value[cursor.value + delta]) return
    pause()
    cursor.value += delta
    inspect()
  }
  function applySelection(box: Box) {
    candidate.value = box
    correction.value = {
      ...original.value,
      [index.value]: { box: [...box], score: 1, confirmed: true },
    }
  }
  function select(box: Box) {
    if (!ready() || !editing.value || playing.value) return
    clear()
    applySelection(box)
  }
  function confirmFrame() {
    if (!correcting.value || !candidate.value || !ready() || playing.value) return
    applySelection(candidate.value)
    finishSelection()
  }
  function updateProgress(event: Extract<TrackingReply, { type: 'loading' | 'segmenting' }>) {
    if (event.type === 'segmenting') progress.value = t('segmenting')
    else
      progress.value =
        event.percent === undefined ? t('loading') : t('download', { percent: event.percent })
  }

  function ready() {
    return (
      !busy.value &&
      !playback.loading.value &&
      !playback.failed.value &&
      shown.value === index.value
    )
  }

  async function segment(point?: Sam2PromptPoint) {
    if (!ready()) return
    if (point) points.value.push(point)
    if (!points.value.some((p) => p.label)) {
      points.value = []
      error.value = t('positive')
      return
    }
    error.value = ''
    retry.value = undefined
    busy.value = 'segment'
    if (!correction.value) {
      candidate.value = undefined
      mask.value = undefined
    }
    task = new AbortController()
    const { signal } = task
    try {
      progress.value = t('loading')
      const result = await client.run(
        {
          type: 'segment',
          index: index.value,
          points: points.value.map((p) => ({ ...p })),
        },
        signal,
        (event) => {
          if (event.type !== 'batch') updateProgress(event)
        },
      )
      if (signal.aborted) return
      if (!result) {
        error.value = t('noMask')
        return
      }
      applySelection(result.box)
      mask.value = result.mask
    } catch {
      if (!signal.aborted) {
        error.value = t('segmentError')
        retry.value = () => void segment()
      }
    } finally {
      busy.value = undefined
    }
  }
  async function run(direction: TrackingDirection) {
    if (correcting.value || !ready() || playing.value) return
    const pivot = index.value
    const previousFrames = frames.value
    const span = ranges.value[direction]
    const total = span.end - span.start
    // Reusing an automatic box after Stop must not create a new boundary.
    const seed = previousFrames[pivot]
    if (!seed || total <= 1) return
    const partial = { ...previousFrames }
    const initial = !hasResults.value
    busy.value = 'run'
    task = new AbortController()
    const { signal } = task
    let done = 0
    let position = pivot
    let count = summary.value.count
    let start = pivot
    let end = pivot
    error.value = ''
    retry.value = undefined
    progress.value = t('loading')
    try {
      await client.run(
        {
          type: 'track',
          tier: tier.value,
          pivot,
          seed: { ...seed, box: [...seed.box] },
          span,
        },
        signal,
        (event) => {
          if (event.type !== 'batch') return updateProgress(event)
          // Keep the full draft stable until commit. Only the current box and
          // contiguous processed interval are reactive during both sweeps.
          for (const { index: i, frame } of event.results) {
            if (!partial[i]) count++
            partial[i] = frame
            start = Math.min(start, i)
            end = Math.max(end, i + 1)
            position = i
            done++
          }
          // Drain completed results after Stop without moving the visible playhead.
          if (event.preview && !signal.aborted) display(position, event.preview)
          live.value = {
            span: { start, end },
            count,
            frame: shown.value === undefined ? undefined : partial[shown.value],
          }
          progress.value = t('processed', { done, total })
        },
      )
      signal.throwIfAborted()
      if (done !== total) throw new Error('Incomplete tracking result')
      if (!closed) commit(partial)
    } catch (cause) {
      if (closed) return
      // A stopped edit retains its new seed. Reusing an existing seed alone
      // changes nothing, and a failed correction must leave the old draft intact.
      const changed = done > 1 || (done === 1 && editing.value)
      if (changed && (signal.aborted || initial)) commit(partial)
      if (!signal.aborted) {
        if (cause instanceof TrackingError) position = cause.index
        error.value = t('runError', { number: position + 1 })
        retry.value = () => void run(direction)
      }
    } finally {
      live.value = undefined
      busy.value = undefined
      if (!closed && !signal.aborted) void read(pivot)
    }
  }
  function stop() {
    task?.abort()
  }
  function snapshot(): TrackDraft {
    return { ...track, name: name.value.trim(), frames: frames.value }
  }
  return {
    ...playback,
    clip,
    bounds,
    extent,
    before,
    after,
    toggleSide,
    name,
    frames,
    original,
    corrected: computed(() => !!correction.value),
    correcting,
    confirmFrame,
    finishSelection,
    editing,
    tool,
    tier,
    candidate,
    mask,
    points,
    busy,
    progress,
    error,
    retry,
    live,
    summary,
    ranges,
    hasResults,
    dirty,
    clear,
    seek,
    play,
    inspect,
    correct,
    undo,
    select,
    segment,
    run,
    stop,
    snapshot,
    canUndo: computed(() => !!correction.value || cursor.value > 0),
    canRedo: computed(() => !correction.value && cursor.value + 1 < history.value.length),
  }
}

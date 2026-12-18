<template>
  <UniversalModal
    show
    :width="maximized ? '100vw' : '90vw'"
    :height="maximized ? '100vh' : '90vh'"
    max-width="100vw"
    max-height="100vh"
    :mask-closable="false"
    :esc-closable="false"
    :closable="!saving"
    @close="close"
  >
    <template #header>
      <div class="row header">
        <strong>{{ t(kind) }}</strong>
        <input
          class="property-input"
          :value="state.name"
          :aria-label="t('name')"
          :placeholder="t('name')"
          :disabled="locked"
          @input="rename"
        />
        <span v-if="!state.name.trim()" class="warn">{{ t('emptyName') }}</span>
        <span v-else-if="original">{{ t('refs', { count: references }) }}</span>
        <span class="space" />
        <HoverButton
          :disabled="locked || (!cursor && !dirty && !editIndex)"
          :title="t('undo')"
          @click="undo(-1)"
          ><component :is="IconComponents.UNDO" size="16px"
        /></HoverButton>
        <HoverButton
          :disabled="
            locked || (editIndex + 1 >= edits.length && (dirty || cursor === history.length - 1))
          "
          :title="t('redo')"
          @click="undo(1)"
          ><component :is="IconComponents.REDO" size="16px"
        /></HoverButton>
        <HoverButton variant="small" @click="maximized = !maximized">{{
          ui(maximized ? 'restore' : 'maximize')
        }}</HoverButton>
      </div>
    </template>
    <div class="layout editor" :inert="saving || discard">
      <div class="workspace">
        <TrackingCanvas
          :source="{ width, height, rotation: 0 }"
          :mode="mode"
          :right-click-exclude="object"
          :transparent="view === 'cutout'"
          :divider="showDivider ? divider : undefined"
          :points="showPrompts ? markers : []"
          :boxes="showPrompts ? boxes.slice(0, -1) : []"
          :candidate="showPrompts ? boxes.at(-1) : undefined"
          :confirmed="confirmed && !dirty"
          path=""
          @ready="canvas = $event"
          @select="selectBox"
          @prompt="addPoint"
          @divide="divide"
        >
          <template #pointActions>
            <button
              v-for="{ i, x, y, kind } in removablePoints"
              :key="i"
              type="button"
              class="remove-point"
              :aria-label="t(kind === 'exclude' ? 'removeExcludePoint' : 'removePoint')"
              :style="{ left: x * 100 + '%', top: y * 100 + '%' }"
              @pointerdown.left.exact.stop
              @click.exact.stop="removePoint(i)"
            />
          </template>
        </TrackingCanvas>
        <aside class="property-section">
          <MaskProgress
            v-if="busy && busy !== 'seek' && busy !== 'init'"
            :action="busy"
            :object="object"
            :model="modelOptions.find((option) => option.value === model)?.label ?? model"
            :backend="backend"
            :flow="flow"
            :video="video"
            :index="index"
            :stopping="busy === 'run' && stop"
          >
            <HoverButton
              v-if="busy === 'run'"
              class="action"
              :disabled="stop"
              @click="stop = true"
              >{{ ui('stopKeep') }}</HoverButton
            >
            <HoverButton v-if="busy === 'preview'" class="action" @click="cancelPreview">{{
              ui('stop')
            }}</HoverButton>
          </MaskProgress>
          <template v-else>
            <slot
              name="tools"
              :editing="editing"
              :preserving="useExistingMask"
              :locked="locked"
              :has-points="!!points.length || useExistingMask"
              :clear="clearPoints"
              :has-layers="!!state.layers.length"
            />
            <template v-if="editing || video">
              <h4>{{ t('model') }}</h4>
              <SearchableSelect
                v-model="model"
                :searchable="false"
                :disabled="locked || dirty"
                :options="modelOptions"
                @change="resetEngine"
              />
            </template>
            <template v-if="editing">
              <HoverButton
                v-if="!candidate"
                class="correct"
                :disabled="locked || !ready || !canPreview"
                @click="preview()"
                >{{ t('preview') }}</HoverButton
              >
              <div v-if="dirty || correcting" class="row edit-actions">
                <HoverButton :disabled="locked" @click="seek(index)">{{ ui('back') }}</HoverButton>
                <HoverButton
                  v-if="candidate"
                  class="action"
                  :disabled="locked"
                  @click="confirmFrame"
                  >{{ t(video ? 'confirm' : 'confirmImage') }}</HoverButton
                >
              </div>
            </template>
            <template v-if="video && !dirty && !correcting && range">
              <p v-if="object">
                {{
                  t(range.end - range.start === 1 ? 'boundary' : 'anchorHint', {
                    time: time(range.anchor),
                  })
                }}
              </p>
              <div class="directions">
                <HoverButton
                  v-for="direction in ['backward', 'forward', 'both'] as const"
                  :key="direction"
                  :class="direction === 'both' ? 'both action' : 'direction'"
                  :disabled="
                    locked ||
                    !ready ||
                    (object && range.end - range.start === 1) ||
                    (direction === 'backward' && range.anchor === range.start) ||
                    (direction === 'forward' && range.anchor === range.end - 1)
                  "
                  :aria-label="directionLabel(direction)"
                  @click="processRange(direction)"
                >
                  <span
                    ><span v-if="direction === 'backward'" aria-hidden="true">← </span
                    >{{ directionLabel(direction)
                    }}<span v-if="direction === 'forward'" aria-hidden="true"> →</span></span
                  >
                  <small
                    >{{ time(direction === 'forward' ? range.anchor : range.start) }} –
                    {{ time(direction === 'backward' ? range.anchor : range.end - 1) }}</small
                  >
                </HoverButton>
              </div>
            </template>
            <h4>{{ t('inspect') }}</h4>
            <div v-if="video" class="row frame-info">
              <span>{{ ui('frame', { number: index + 1 }) }}</span
              ><span class="space" />
              <span :class="{ confirmed, done: covered && !confirmed }">{{
                busy && scrubTarget === undefined
                  ? t('loading')
                  : dirty
                    ? t('pendingFrame')
                    : confirmed
                      ? ui('confirmed')
                      : covered
                        ? t('done')
                        : t('missing')
              }}</span>
            </div>
            <HoverButton
              v-if="!editing"
              class="correct"
              :disabled="locked || !ready"
              @click="correct"
              >{{ t(covered ? 'correct' : 'choose') }}</HoverButton
            >
            <slot
              v-if="video && anchors.length"
              name="anchors"
              :locked="locked || dirty"
              :previous="previous"
              :next="next"
              :seek="seek"
            />
            <p v-if="error" class="warn" role="alert">{{ error }}</p>
            <p v-else-if="dirty && canPreview">
              {{ t(video ? 'pending' : 'pendingImage') }}
            </p>
            <p v-else-if="gap" class="warn">{{ t('gap') }}</p>
            <div class="scope">
              <div class="row">
                <span>{{ t('view') }}</span>
                <slot name="compare" :disabled="view === 'original'" />
              </div>
              <div class="navigation">
                <HoverButton
                  v-for="key in ['overlay', 'cutout', 'matte', 'original']"
                  :key="key"
                  variant="small"
                  :aria-pressed="view === key"
                  @click="changeView(key)"
                  >{{ t(key) }}</HoverButton
                >
              </div>
            </div>
          </template>
        </aside>
      </div>
      <TrackingTimeline
        v-if="video && first < end"
        :clip="bounds"
        :bounds="bounds"
        :index="scrubTarget ?? index"
        :playing="playing"
        :locked="dirty || (!!busy && busy !== 'seek')"
        :summary="summary"
        :processed="processed"
        @seek="seek"
        @play="play"
      />
    </div>
    <template #footer>
      <div class="row">
        <span v-if="video">{{ ui('processed', { done: count, total: end - first }) }}</span>
        <span class="details"
          >{{ width }} × {{ height }} <template v-if="backend"> · {{ backend }}</template></span
        >
        <span class="space" />
        <HoverButton variant="large" :disabled="saving" @click="close">{{
          t('cancel')
        }}</HoverButton>
        <HoverButton
          variant="large"
          class="action"
          :disabled="
            locked ||
            !state.name.trim() ||
            !state.layers.length ||
            gap ||
            dirty ||
            (!!original && !base)
          "
          @click="save"
          >{{ t('save') }}</HoverButton
        >
      </div>
    </template>
  </UniversalModal>
  <UniversalModal
    v-if="discard"
    show
    :z-index="1010"
    :title="ui('discardTitle')"
    :cancel-text="ui('stay')"
    :confirm-text="ui('discard')"
    @close="discard = false"
    @confirm="emit('close')"
    >{{ t('discardHint') }}</UniversalModal
  >
</template>
<script setup lang="ts">
import { computed, watch, ref, shallowReactive, shallowRef, onMounted, onBeforeUnmount } from 'vue'
import HoverButton from '@/components/base/HoverButton.vue'
import SearchableSelect from '@/components/base/SearchableSelect.vue'
import TrackingCanvas from '@/components/tracking/TrackingCanvas.vue'
import TrackingTimeline from '@/components/tracking/TrackingTimeline.vue'
import { useTrackingText } from '@/components/tracking/text'
import { IconComponents } from '@/constants/iconComponents'
import type { Sam2PromptPoint } from '@/core/tracking/segment'
import type { Box } from '@/core/tracking/track'
import UniversalModal from '@/components/modals/UniversalModal.vue'
import MaskProgress from './MaskProgress.vue'
import type { MaskWriteProgress } from '@/core/segmentation/codec'
import type { MaskEditorProps, ModelOption, SelectionTool, MaskWorkflow } from './maskEditorTypes'
import { assetPersistenceService } from '@/core/asset/persistence'
import { RENDERER_FPS } from '@/core/mediabunny/constant'
import { drawUpright } from '@/core/tracking/reader'
import type { MaskPrompt, SubjectMask } from '@/core/segmentation/mask'
import type { MaskPrior } from '@/core/segmentation/correction'
import { createPortraitPreview, MASK_OVERLAY_RGB } from '@/core/segmentation/portraitPreview'
import { MaskInference, type Model } from '@/core/segmentation/inference'
import { openSubjectMask, publishMask } from '@/core/segmentation/storage'
import {
  objectPasses,
  objectRange,
  portraitPasses,
  processedRanges,
  reverseBatches,
  type MaskDirection,
  type MaskPass,
} from '@/core/segmentation/direction'
import { saveMaskRange } from '@/core/segmentation/save'
import {
  stageRange,
  readLayerRange,
  readDraftFrame,
  layerAt,
  mergedFrames,
  ranges,
  type Layer,
  type DraftState,
} from '@/core/segmentation/draft'
import { framesToTimecodeCompact as time } from '@/core/utils/timeUtils'
import { useMaskText } from './text'
const props = defineProps<
  MaskEditorProps & {
    kind: SubjectMask['type']
    modelOptions: ModelOption[]
    tool?: SelectionTool
    compare?: boolean
  }
>()
const emit = defineEmits<{ close: [] }>()
const t = useMaskText()
const ui = useTrackingText()
const maximized = ref(false)
const discard = ref(false)
const playing = ref(false)
const correcting = ref(false)
const { asset, clip, original } = props
const video = clip.mediaType === 'video'
const start = video ? clip.timeRange.clipStartTime : 0
const first = ref(start)
const end = video ? clip.timeRange.clipEndTime : 1
const source = asset.source
const bunny = asset.runtime.bunny!
const runtime = clip.runtime.clipRuntime!
const controller = new AbortController()
const signal = controller.signal
const session = assetPersistenceService.captureContext()
const context = {
  ...session,
  assertActive() {
    signal.throwIfAborted()
    session.assertActive()
    if (
      asset.source !== source ||
      clip.runtime.clipRuntime !== runtime ||
      asset.runtime.bunny !== bunny
    )
      throw Error(t('invalid'))
  },
}
const kind = props.kind
const object = kind === 'object'
const model = ref<Model>(props.modelOptions[0].value)
let engine: MaskInference | undefined
function defaultName() {
  const names = new Set(asset.metadata?.subjectMasks?.map((m) => m.name))
  let number = names.size + 1
  while (names.has(t('defaultName', { number }))) number++
  return t('defaultName', { number })
}
const history = shallowRef<DraftState[]>([
  { name: original?.name ?? defaultName(), layers: [], prompts: original?.prompts ?? [] },
])
const cursor = ref(0)
const state = computed(() => history.value[cursor.value])
const layers = new Set<Layer>()
const base = shallowRef<Layer>()
const spans = computed(() => ranges(state.value.layers))
const gap = computed(() => spans.value.some((s) => !s.layer))
const parts = computed(() =>
  spans.value
    .filter((s) => s.layer && s.start < end && s.end > first.value)
    .map((s) => ({ start: Math.max(first.value, s.start), end: Math.min(end, s.end) })),
)
const anchors = computed(() =>
  [
    ...new Set(state.value.prompts.map((p) => p.frame).filter((i) => i >= first.value && i < end)),
  ].sort((a, b) => a - b),
)
const bounds = computed(() => ({ start: first.value, end }))
const index = ref(Math.max(start, Math.min(end - 1, props.initial)))
const previous = computed(() => anchors.value.filter((i) => i < index.value).at(-1))
const next = computed(() => anchors.value.find((i) => i > index.value))
const confirmed = computed(() => anchors.value.includes(index.value))
const covered = computed(() => !!layerAt(state.value.layers, index.value))
const editing = computed(() => !covered.value || correcting.value)
const summary = computed(() => {
  // 已保存的单个 WebM 可能包含多个确认帧。只在区间边界和确认帧处分段。
  const runs: { start: number; end: number; status: 'done' | 'confirmed' }[] = []
  let j = 0
  for (const part of parts.value) {
    let at = part.start
    while (j < anchors.value.length && anchors.value[j] < part.end) {
      const i = anchors.value[j++]
      if (i < at) continue
      if (i > at) runs.push({ start: at, end: i, status: 'done' })
      runs.push({ start: i, end: i + 1, status: 'confirmed' })
      at = i + 1
    }
    if (at < part.end) runs.push({ start: at, end: part.end, status: 'done' })
  }
  return { runs, anchors: anchors.value, temporary: new Set<number>() }
})
const range = computed(() =>
  object
    ? objectRange(anchors.value, index.value, first.value, end)
    : { start: first.value, end, anchor: index.value },
)
function directionLabel(direction: MaskDirection) {
  return t((object ? 'objectDirections.' : 'directions.') + direction)
}
const canvas = ref<HTMLCanvasElement>()
const frame = document.createElement('canvas')
const width = ref(bunny.bunnyMedia?.width ?? bunny.imageClip!.width)
const height = ref(bunny.bunnyMedia?.height ?? bunny.imageClip!.height)
const busy = ref('init')
const flow = shallowReactive<MaskWorkflow>({
  passes: [],
  passIndex: 0,
  readFrames: 0,
  generated: 0,
  fallback: false,
  saveMode: 'merge',
})
function reportWrite(progress: MaskWriteProgress) {
  flow.write = progress
}
const backend = ref('')
const ready = ref(false)
const saving = computed(() => busy.value === 'saving')
const scrubTarget = ref<number>()
const locked = computed(() => !!busy.value || playing.value || scrubTarget.value !== undefined)
const processed = computed(() =>
  busy.value === 'run' ? processedRanges(flow.passes, flow.generated) : [],
)
const count = computed(() => {
  let frames = parts.value.reduce((n, part) => n + part.end - part.start, 0)
  for (const live of processed.value) {
    frames += live.end - live.start
    for (const part of parts.value) {
      frames -= Math.max(0, Math.min(live.end, part.end) - Math.max(live.start, part.start))
    }
  }
  return frames
})
const stop = ref(false)
const error = ref('')
const view = ref(object ? 'overlay' : 'cutout')
watch(() => props.compare, paint)
const divider = ref(0.5)
const points = ref<MaskPrompt[]>([])
const candidate = shallowRef<Uint8Array>()
const dirty = ref(false)
// 未确认点只维护标注历史，避免为每次点击常驻整帧 Alpha。
const edits = shallowRef<{ prompts: MaskPrompt[]; preserve: boolean }[]>([])
const editIndex = ref(0)
const useExistingMask = computed(
  () => object && correcting.value && edits.value[editIndex.value]?.preserve,
)
const canPreview = computed(() => {
  if (!object) return true
  if (useExistingMask.value) return points.value.length > edits.value[0].prompts.length
  return points.value.some((p) => p.kind !== 'exclude')
})
function recordPoints(next: MaskPrompt[], preserve = useExistingMask.value) {
  view.value = 'overlay'
  const previous = preserve && next.length === points.value.length + 1 ? candidate.value : undefined
  edits.value = [...edits.value.slice(0, editIndex.value + 1), { prompts: next, preserve }]
  applyPointEdit(editIndex.value + 1, previous)
}
function applyPointEdit(edit: number, previous?: Uint8Array) {
  editIndex.value = edit
  points.value = edits.value[edit].prompts
  dirty.value = useExistingMask.value
    ? canPreview.value
    : edit > 0 && (points.value.length > 0 || covered.value)
  candidate.value = undefined
  error.value = ''
  paint()
  if (dirty.value && canPreview.value) void preview(previous)
}
let alpha: Uint8Array | undefined
let generation = 0
const showDivider = computed(
  () =>
    !object &&
    props.compare &&
    view.value !== 'original' &&
    (covered.value || !!candidate.value || busy.value === 'run'),
)
const mode = computed(() => {
  if (locked.value || !ready.value) return null
  if (!object) return showDivider.value ? 'compare' : null
  if (!editing.value) return null
  return props.tool === 'keep' ? 'point' : (props.tool ?? null)
})
const showPrompts = computed(
  () => object && view.value === 'overlay' && !playing.value && busy.value !== 'run',
)
// 使用原始标注索引，点和框混排时也能精确删除。
const removablePoints = computed(() => {
  if (!showPrompts.value || !mode.value) return []
  return points.value.flatMap((p, i) => (p.kind === 'box' ? [] : [{ i, ...p }]))
})
const boxes = computed<Box[]>(() =>
  points.value.flatMap<Box>((p) =>
    p.kind === 'box'
      ? [
          [
            p.x0 * width.value,
            p.y0 * height.value,
            (p.x1 - p.x0) * width.value,
            (p.y1 - p.y0) * height.value,
          ],
        ]
      : [],
  ),
)
const markers = computed<Sam2PromptPoint[]>(() =>
  points.value.flatMap<Sam2PromptPoint>((p) =>
    p.kind === 'box'
      ? []
      : [{ x: p.x * width.value, y: p.y * height.value, label: p.kind === 'keep' ? 1 : 0 }],
  ),
)
function resetEngine() {
  engine?.dispose()
  engine = undefined
  flow.loading = undefined
  backend.value = ''
}
function push(update: Partial<DraftState>) {
  const branched = cursor.value + 1 < history.value.length
  history.value = [...history.value.slice(0, cursor.value + 1), { ...state.value, ...update }]
  cursor.value++
  if (branched) {
    const retained = new Set(history.value.flatMap((state) => state.layers))
    for (const layer of layers)
      if (!retained.has(layer)) {
        layers.delete(layer)
        void layer.dispose().catch(console.warn)
      }
  }
}
function rename(e: Event) {
  push({ name: (e.target as HTMLInputElement).value })
}
function undo(delta: number) {
  if (locked.value) return
  const edit = editIndex.value + delta
  if (edits.value[edit]) {
    applyPointEdit(edit)
    return
  }
  if (dirty.value && delta > 0) return
  if (dirty.value && delta < 0) {
    void seek(index.value)
    return
  }
  const n = cursor.value + delta
  if (!history.value[n]) return
  cursor.value = n
  void seek(index.value)
}
async function* read(from: number, to: number, readSignal = signal) {
  const token = generation
  context.assertActive()
  if (frame.width !== width.value) frame.width = width.value
  if (frame.height !== height.value) frame.height = height.value
  const ctx = frame.getContext('2d', { willReadFrequently: object })!
  if (!video) {
    ctx.clearRect(0, 0, frame.width, frame.height)
    ctx.drawImage(bunny.imageClip!, 0, 0, frame.width, frame.height)
    yield 0
    return
  }
  for (let base = from; base < to; base += 120) {
    const frames = Array.from({ length: Math.min(120, to - base) }, (_, i) => base + i)
    let next = base
    for await (const sample of runtime.iterateVisualFrames(frames, { signal: readSignal })) {
      context.assertActive()
      if (readSignal.aborted || generation !== token) return
      if (!sample.videoFrame || sample.clipFrame !== next++)
        throw Error(t('unavailable') + ' ' + time(sample.clipFrame))
      ctx.clearRect(0, 0, frame.width, frame.height)
      drawUpright(
        ctx,
        { width: frame.width, height: frame.height, rotation: sample.clockwiseRotation },
        sample.videoFrame,
      )
      yield sample.clipFrame
    }
    if (next !== base + frames.length) throw Error(t('unavailable') + ' ' + time(next))
  }
}
async function* readPass(pass: MaskPass) {
  // 只统计要写入的素材帧。倒序预读可能领先推理一整批，重置模型的锚点不重复计数。
  async function* source(low: number, high: number) {
    for await (const i of read(low, high)) {
      if (i >= pass.start && i < pass.end) flow.readFrames++
      yield i
    }
  }
  if (!pass.reverse) {
    yield* source(pass.anchor, pass.end)
    return
  }
  const ctx = frame.getContext('2d', { willReadFrequently: object })!
  async function* capture(low: number, high: number) {
    for await (const index of source(low, high)) {
      yield { index, image: new VideoFrame(frame, { timestamp: index }) }
    }
  }
  for await (const { index, image } of reverseBatches(
    pass.start,
    pass.anchor + 1,
    width.value * height.value * 4,
    capture,
    signal,
    ({ image }) => image.close(),
  )) {
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(image, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
    yield index
  }
}
// 播放只读已保存或已确认的结果。两路按相同素材帧号顺序读取，不触发推理。
async function* playbackMasks(from: number) {
  let at = from
  for (const part of spans.value) {
    if (part.end <= from || part.start >= end || !part.layer) continue
    while (at < part.start) {
      yield undefined
      at++
    }
    const until = Math.min(part.end, end)
    yield* readLayerRange(part.layer, at, until, signal)
    at = until
  }
  while (at < end) {
    yield undefined
    at++
  }
}
async function play() {
  if (!video || dirty.value || busy.value || scrubTarget.value !== undefined) return
  if (playing.value) {
    await seek(index.value)
    return
  }
  const token = ++generation
  const from = index.value === end - 1 ? first.value : index.value
  const masks = playbackMasks(from)
  playing.value = true
  correcting.value = false
  error.value = ''
  let clock = 0
  try {
    for await (const i of read(from, end)) {
      const result = await masks.next()
      if (signal.aborted || token !== generation) return
      if (result.done) throw Error(t('unavailable'))
      if (i === from) clock = performance.now()
      const delay = clock + (1000 * (i - from)) / RENDERER_FPS - performance.now()
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
      if (signal.aborted || token !== generation) return
      index.value = i
      restorePoints(i)
      alpha = result.value
      ready.value = true
      paint()
    }
  } catch (e) {
    if (!signal.aborted && token === generation) error.value = String(e)
  } finally {
    await masks.return()
    if (token === generation) playing.value = false
  }
}
function restorePoints(i: number) {
  points.value = state.value.prompts.filter((p) => p.frame === i)
  edits.value = [{ prompts: points.value, preserve: true }]
  editIndex.value = 0
}
// 时间尺跟随指针，画布和标注只在同一帧的原画、蒙版都就绪后一起切换。
let pendingSeek: { controller: AbortController; target: number } | undefined
async function readSource(i: number, readSignal: AbortSignal) {
  for await (const _ of read(i, i + 1, readSignal)) return
  throw Error(t('unavailable') + ' ' + time(i))
}
async function seek(i: number, dragging = false) {
  if ((busy.value && busy.value !== 'seek') || i < first.value || i >= end) return
  // 拖动期间只保留一个在途帧和最新目标，避免高频移动让每一帧都在显示前失效。
  const wasDragging = scrubTarget.value !== undefined
  scrubTarget.value = dragging ? i : undefined
  if (wasDragging && dragging && pendingSeek) return
  // 松手时复用已经显示或正在读取的目标帧。只有目标不同才抢占拖动中的读取。
  if (wasDragging && !dragging) {
    if (pendingSeek?.target === i) {
      index.value = i
      return
    }
    if (!pendingSeek && ready.value && index.value === i) return
  }
  pendingSeek?.controller.abort()
  const request = { controller: new AbortController(), target: i }
  pendingSeek = request
  const { signal: readSignal } = request.controller
  const token = ++generation
  playing.value = false
  correcting.value = false
  busy.value = 'seek'
  if (!dragging) index.value = i
  dirty.value = false
  candidate.value = undefined
  error.value = ''
  try {
    do {
      const target = scrubTarget.value ?? i
      request.target = target
      const layer = layerAt(state.value.layers, target)
      ready.value = false
      const [, bytes] = await Promise.all([
        readSource(target, readSignal),
        layer && readDraftFrame(layer, target, readSignal),
      ])
      if (token !== generation || readSignal.aborted) return
      index.value = target
      restorePoints(target)
      alpha = bytes
      ready.value = true
      paint()
    } while (scrubTarget.value !== undefined && scrubTarget.value !== index.value)
  } catch (e) {
    if (!readSignal.aborted && token === generation) error.value = String(e)
    request.controller.abort()
  } finally {
    if (pendingSeek === request) {
      pendingSeek = undefined
      busy.value = ''
    }
  }
}
function correct() {
  correcting.value = true
  if (object) changeView('overlay')
}
function changeView(key: string) {
  view.value = key
  paint()
}
let portraitPreview: ReturnType<typeof createPortraitPreview> | undefined
function paint() {
  const output = canvas.value
  if (!output || !frame.width || !ready.value) return
  const w = frame.width,
    h = frame.height
  if (output.width !== w || output.height !== h) {
    output.width = w
    output.height = h
  }
  const ctx = output.getContext('2d')!
  const bytes =
    candidate.value ?? (object && dirty.value && !useExistingMask.value ? undefined : alpha)
  const preview = view.value
  const left = !object && props.compare ? Math.ceil(divider.value * w) : 0
  const original = !bytes || preview === 'original'
  if (!object && !original && left < w && portraitPreview !== null) {
    try {
      portraitPreview ??= createPortraitPreview(w, h)
      if (portraitPreview) {
        const image = portraitPreview.draw(frame, bytes, left, preview)
        ctx.globalCompositeOperation = 'copy'
        ctx.drawImage(image, 0, 0)
        ctx.globalCompositeOperation = 'source-over'
        return
      }
    } catch {
      portraitPreview?.dispose()
      portraitPreview = null
      ctx.globalCompositeOperation = 'source-over'
    }
  }
  // 原画直接复制。只读回需要合成的区域，内层循环不访问 Vue 响应式状态。
  if (original || left) {
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(frame, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
  }
  if (original || left >= w) return
  const image = frame.getContext('2d')!.getImageData(left, 0, w - left, h)
  const data = image.data
  const [red, green, blue] = MASK_OVERLAY_RGB
  let p = 0
  for (let row = 0; row < h; row++) {
    const end = (row + 1) * w
    for (let i = row * w + left; i < end; i++, p += 4) {
      const a = bytes[i]
      if (preview === 'matte') {
        data[p] = data[p + 1] = data[p + 2] = a
        data[p + 3] = 255
      } else if (preview === 'overlay') {
        const k = a / 510
        data[p] = data[p] * (1 - k) + red * k
        data[p + 1] = data[p + 1] * (1 - k) + green * k
        data[p + 2] = data[p + 2] * (1 - k) + blue * k
      } else data[p + 3] *= a / 255
    }
  }
  ctx.putImageData(image, left, 0)
}
function divide(value: number) {
  divider.value = value
  paint()
}
function addPoint(point: Sam2PromptPoint) {
  if (!object || !mode.value) return
  recordPoints([
    ...points.value,
    {
      kind: point.label ? 'keep' : 'exclude',
      frame: index.value,
      x: point.x / width.value,
      y: point.y / height.value,
    },
  ])
}
function removePoint(i: number) {
  const point = points.value[i]
  if (!mode.value || !point || point.kind === 'box') return
  recordPoints(
    points.value.filter((_, index) => index !== i),
    useExistingMask.value && i >= edits.value[0].prompts.length,
  )
}
function selectBox([x, y, w, h]: Box, adjusting: boolean) {
  if (!object || !mode.value) return
  const prompts = [...points.value]
  const previous = prompts.map((p) => p.kind).lastIndexOf('box')
  const box: MaskPrompt = {
    frame: index.value,
    kind: 'box',
    x0: x / width.value,
    y0: y / height.value,
    x1: Math.min(1, (x + w) / width.value),
    y1: Math.min(1, (y + h) / height.value),
  }
  if (adjusting && previous >= 0) prompts[previous] = box
  else prompts.push(box)
  recordPoints(
    prompts,
    useExistingMask.value && (!adjusting || previous >= edits.value[0].prompts.length),
  )
}
function clearPoints() {
  recordPoints([], false)
}
async function infer(reset: boolean, prompts = points.value, prior?: MaskPrior) {
  engine ??= new MaskInference(model.value, video, (progress) => (flow.loading = progress))
  backend.value = engine.backend.toUpperCase()
  return engine.infer(frame, prompts, reset, signal, prior)
}
function switchToWasm() {
  if (!engine?.fallback()) return false
  flow.loading = undefined
  backend.value = 'WASM'
  flow.fallback = true
  return true
}
function cancelPreview() {
  resetEngine()
}
async function preview(previous?: Uint8Array) {
  async function predict() {
    if (!useExistingMask.value) return infer(true)
    // 新点只计算一次。撤销、重做或调整框时，从这一帧的原始蒙版重放本次修改。
    let base = previous ?? alpha
    if (!base) throw Error(t('unavailable'))
    const start = previous ? points.value.length - 1 : edits.value[0].prompts.length
    for (const point of points.value.slice(start)) {
      base = await infer(true, [point], {
        kind: point.kind === 'exclude' ? 'subtract' : 'add',
        alpha: base,
      })
    }
    return base
  }
  busy.value = 'preview'
  flow.fallback = false
  flow.write = undefined
  error.value = ''
  try {
    try {
      candidate.value = await predict()
    } catch (e) {
      if ((e as Error).name === 'AbortError' || signal.aborted || !switchToWasm()) throw e
      candidate.value = await predict()
    }
    dirty.value = true
    paint()
  } catch (e) {
    if ((e as Error).name !== 'AbortError') error.value = String(e)
  } finally {
    busy.value = ''
  }
}
function commitLayers(staged: Layer[], prompts: MaskPrompt[]) {
  for (const layer of staged) layers.add(layer)
  push({ layers: [...state.value.layers, ...staged], prompts })
  dirty.value = false
  candidate.value = undefined
}
async function confirmFrame() {
  if (!candidate.value || busy.value) return
  busy.value = 'confirm'
  flow.fallback = false
  flow.write = undefined
  try {
    const layer = await stageRange(
      context,
      index.value,
      index.value + 1,
      width.value,
      height.value,
      [candidate.value],
      signal,
      false,
      reportWrite,
    )
    if (signal.aborted) return await layer.dispose()
    commitLayers(
      [layer],
      [...state.value.prompts.filter((p) => p.frame !== index.value), ...points.value],
    )
    busy.value = ''
    await seek(index.value)
  } catch (e) {
    error.value = String(e)
    busy.value = ''
  }
}
async function processRange(direction: MaskDirection) {
  if (locked.value || dirty.value || !ready.value || !range.value) return
  flow.passes = object
    ? objectPasses(direction, range.value)
    : portraitPasses(direction, first.value, end, index.value)
  if (!flow.passes.length) return
  stop.value = false
  busy.value = 'run'
  error.value = ''
  flow.fallback = false
  flow.write = undefined
  let failedInference = false
  let anchorMask: MaskPrior | undefined
  async function* generate(pass: MaskPass) {
    let pending: Uint8Array | undefined
    for await (const i of readPass(pass)) {
      if (pending && stop.value) break
      index.value = i
      points.value = state.value.prompts.filter((p) => p.frame === i)
      // 先把当前帧发给推理线程，再交出上一帧做 VP9 编码。
      // 最多缓存一帧，编码失败时也要收完已发出的请求，避免重用忙碌的 Worker。
      const task = infer(
        i === pass.anchor,
        points.value,
        i === pass.anchor ? anchorMask : undefined,
      ).then(
        (value) => ({ value }),
        (error) => ({ error }),
      )
      let result
      try {
        if (pending) yield pending
      } finally {
        result = await task
      }
      if ('error' in result) {
        failedInference = true
        throw result.error
      }
      alpha = result.value
      paint()
      if (i < pass.start || i >= pass.end) continue
      flow.generated++
      if (object) yield alpha
      else pending = alpha
      if (stop.value) break
    }
    if (pending) yield pending
  }
  async function run() {
    flow.generated = 0
    if (object && !anchorMask) {
      const anchor = flow.passes[0].anchor
      const layer = layerAt(state.value.layers, anchor)
      if (!layer) throw Error(t('unavailable'))
      anchorMask = { kind: 'anchor', alpha: await readDraftFrame(layer, anchor, signal) }
    }
    const staged: Layer[] = []
    try {
      for (const [i, pass] of flow.passes.entries()) {
        flow.passIndex = i
        flow.readFrames = 0
        flow.write = undefined
        staged.push(
          await stageRange(
            context,
            pass.start,
            pass.end,
            width.value,
            height.value,
            generate(pass),
            signal,
            pass.reverse,
            reportWrite,
          ),
        )
        signal.throwIfAborted()
        if (stop.value) break
      }
      // 双向处理属于同一次操作，失败时不将其中一侧写进撤销历史。
      commitLayers(staged, state.value.prompts)
    } catch (e) {
      await Promise.allSettled(staged.map((layer) => layer.dispose()))
      throw e
    }
  }
  try {
    try {
      await run()
    } catch (e) {
      if (!failedInference || signal.aborted || !switchToWasm()) throw e
      await run()
    }
    busy.value = ''
    await seek(index.value)
  } catch (e) {
    busy.value = ''
    if (!signal.aborted) await seek(index.value)
    error.value = String(e)
  }
}
async function save() {
  busy.value = 'saving'
  flow.fallback = false
  flow.write = undefined
  error.value = ''
  const name = state.value.name.trim()
  try {
    if (original && state.value.layers.length === 1 && state.value.layers[0] === base.value) {
      flow.saveMode = 'rename'
      reportWrite({ stage: 'commit' })
      await assetPersistenceService.commitSubjectMask(asset, context, original, {
        ...original,
        name,
      })
    } else {
      const record = {
        id: original?.id ?? crypto.randomUUID(),
        type: kind,
        name,
        startFrame: spans.value[0].start,
        endFrame: spans.value.at(-1)!.end,
        ...(object
          ? {
              prompts: state.value.prompts.map((p) => ({ ...p })).sort((a, b) => a.frame - b.frame),
            }
          : {}),
      }
      const last = state.value.layers.at(-1)!
      if (last.forwardBlob && last.start === record.startFrame && last.end === record.endFrame) {
        flow.saveMode = 'publish'
        const dataHash = await publishMask(
          context,
          asset.id,
          last.forwardBlob,
          { width: width.value, height: height.value, count: record.endFrame - record.startFrame },
          signal,
          reportWrite,
        )
        reportWrite({ stage: 'commit' })
        await assetPersistenceService.commitSubjectMask(asset, context, original, {
          ...record,
          dataHash,
        })
      } else {
        flow.saveMode = 'merge'
        await saveMaskRange(
          asset,
          context,
          original,
          {
            ...record,
            width: width.value,
            height: height.value,
            frames: mergedFrames(state.value.layers, signal),
          },
          signal,
          reportWrite,
        )
      }
    }
    emit('close')
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = ''
  }
}
function close() {
  if (saving.value) return
  if (playing.value) void seek(index.value)
  if (dirty.value || cursor.value || ['preview', 'run', 'confirm'].includes(busy.value))
    discard.value = true
  else emit('close')
}
function key(e: KeyboardEvent) {
  e.stopPropagation()
  if (e.key === 'Escape') {
    if (discard.value) discard.value = false
    else close()
    return
  }
  if (discard.value || e.target instanceof HTMLInputElement || busy.value) return
  if (e.key === ' ' && video) {
    if (e.target instanceof HTMLButtonElement && e.target.classList.contains('remove-point')) return
    e.preventDefault()
    void play()
    return
  }
  if (!playing.value && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault()
    undo(e.shiftKey ? 1 : -1)
  }
  if (!video || dirty.value) return
  if (e.key === 'Home') void seek(first.value)
  if (e.key === 'End') void seek(end - 1)
  if (e.key === 'ArrowLeft') void seek(index.value - 1)
  if (e.key === 'ArrowRight') void seek(index.value + 1)
}
onMounted(async () => {
  window.addEventListener('keydown', key, true)
  let failure = ''
  if (video) {
    try {
      const range = await bunny.bunnyMedia!.getVideoDisplayRange()
      first.value = Math.max(start, Math.ceil(range.start * RENDERER_FPS - 1e-6))
      index.value = Math.max(first.value, index.value)
      if (first.value >= end) failure = t('unavailable')
    } catch (e) {
      failure = String(e)
    }
  }
  if (original) {
    try {
      const reader = await openSubjectMask(context, asset.id, original, signal)
      width.value = reader.width
      height.value = reader.height
      base.value = {
        reader,
        start: original.startFrame,
        end: original.endFrame,
        dispose: reader.dispose,
      }
      layers.add(base.value)
      history.value = [{ ...state.value, layers: [base.value] }]
    } catch (e) {
      failure = String(e)
    }
  }
  if (signal.aborted) return
  busy.value = ''
  await seek(index.value)
  if (failure) error.value = failure
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', key, true)
  pendingSeek?.controller.abort()
  controller.abort()
  portraitPreview?.dispose()
  engine?.dispose()
  for (const layer of layers) void layer.dispose().catch(console.warn)
})
</script>
<style scoped src="../tracking/analysisModal.css"></style>
<style scoped>
.editor {
  --keep-point-color: var(--color-accent-primary);
}
.remove-point {
  position: absolute;
  transform: translate(-50%, -50%);
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
}
.remove-point:is(:hover, :focus-visible) {
  background: #ffdb45;
  box-shadow:
    0 0 0 1px #0006,
    0 1px 3px #0006;
}
.remove-point:is(:hover, :focus-visible)::after {
  content: '';
  display: block;
  margin: auto;
  width: 9px;
  height: 2px;
  border-radius: 1px;
  background: #241c04;
}
.details {
  font-size: var(--font-size-sm);
  font-variant-numeric: tabular-nums;
}
.details {
  color: var(--color-text-tertiary);
}
.frame-info {
  font-variant-numeric: tabular-nums;
}
</style>

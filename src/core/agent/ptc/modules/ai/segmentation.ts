import type { Handler } from '../../sdk/handler'
import { visualSource } from '../access'
import type { ExecutionResources } from '../../runtime/resources'
import { abortable } from '@/core/utils/abortable'
import { reactive } from 'vue'
import type { ToolExecutionContext } from '../../../runtime/toolTypes'
import { startPtcProgress } from '../../runtime/progress'
import { rgba, pixelCount } from '@/core/asset/files/pixels'
import { MaskInference, type MaskPrompt, type Model } from '@/core/segmentation/inference'
import { MediaBunnyTimelineClipRuntime } from '@/core/timelineitem/runtime/MediaBunnyTimelineClipRuntime'
import { drawUpright, readFrames } from '@/core/tracking/reader'
import { selectionBox } from '@/core/tracking/segment'
import { frame } from '../../shared/frames'
import { check, record, PtcError, type Request, type Response } from '../../shared/protocol'
import { parseSubjectBox, videoSource, type VisualFile } from './tracking'

type Source = Awaited<ReturnType<typeof videoSource>>
export type SelectionCache = { engine?: MaskInference }

function precise(quality: unknown = 'fast') {
  check(quality === 'fast' || quality === 'precise', 'quality 只接受 fast 或 precise')
  return quality === 'precise'
}

function prompts(input: Record<string, unknown>, width: number, height: number) {
  const result: MaskPrompt[] = []
  if (input.box !== undefined) {
    const [x, y, w, h] = parseSubjectBox(input.box, width, height)
    result.push({
      kind: 'box',
      x0: x / width,
      y0: y / height,
      x1: (x + w) / width,
      y1: (y + h) / height,
    })
  }
  if (input.points !== undefined) {
    check(Array.isArray(input.points) && input.points.length, 'points 不能为空')
    for (const point of input.points) {
      record(point, ['x', 'y', 'label'])
      const { x, y, label = 1 } = point
      check(
        typeof x === 'number' &&
          x >= 0 &&
          x < width &&
          typeof y === 'number' &&
          y >= 0 &&
          y < height,
        '选点超出图像',
        'invalid_range',
      )
      check(label === 0 || label === 1, 'label 只接受 0 或 1')
      result.push({ kind: label ? 'keep' : 'exclude', x: x / width, y: y / height })
    }
  }
  check(
    result.some((p) => p.kind !== 'exclude'),
    '至少需要一个前景点或框',
  )
  return result
}

// 仅在初始化时允许降级，流中途重建 Worker 会丢失循环状态。
async function initialize<T>(engine: MaskInference, current: () => void, run: () => Promise<T>) {
  try {
    return await run()
  } catch (error) {
    current()
    if (!engine.fallback()) throw error
    return run()
  }
}

export const selectSubject: Handler = async ({ execution, assertActive: verify }, req) => {
  const {
    session: { analysis: cache },
    signal,
    toolCallId,
  } = execution
  const [first, input] = req.args
  const image = req.pixels?.[0]
  const id = req.imageId
  check(
    first === null && image && id && req.pixels?.length === 1,
    '需要原始图像句柄',
    'invalid_handle',
  )
  record(input, ['points', 'box', 'quality'])
  const { width, height } = image
  const points = prompts(input, width, height)
  const model = precise(input.quality) ? 'sam2.1-bplus' : 'sam2.1-hiera-tiny'
  if (cache.engine?.model !== model) {
    cache.engine?.dispose()
    cache.engine = new MaskInference(model, false, () => {})
  }
  const engine = cache.engine
  const release = startPtcProgress(toolCallId, { percent: undefined }, signal)
  try {
    const { alpha, score } = await initialize(engine, verify, () =>
      engine.select(new ImageData(rgba(image, 640 * 1024 ** 2), width, height), id, points, signal),
    )
    verify()
    check(typeof score === 'number' && Number.isFinite(score), '主体分数无效', 'analysis_failed')
    return {
      value: { box: selectionBox(alpha, width, height, score), score },
      pixels: { width, height, layout: 'gray8', data: alpha },
    }
  } catch {
    if (cache.engine === engine) cache.engine = undefined
    engine.dispose()
    verify()
    throw new PtcError('analysis_failed', '主体点选失败')
  } finally {
    release()
  }
}

function options(req: Request, { duration, source: { width, height } }: Source) {
  const [, input = {}] = req.args
  const portrait = req.name === 'ai.segmentPortrait'
  record(
    input,
    portrait ? ['start', 'stop', 'model'] : ['start', 'stop', 'frame', 'quality', 'mask'],
  )
  const { start = 0, stop = duration } = input
  check(
    frame(start) && frame(stop) && start < stop && stop <= duration,
    '需要 0 ≤ start < stop ≤ 素材帧数',
    'invalid_range',
  )
  const range = { start, stop, width, height }
  pixelCount(width, height)
  if (portrait) {
    const { model = 'rvm-mobilenetv3' } = input
    check(model === 'rvm-mobilenetv3' || model === 'rvm-resnet50', '无效的人像模型')
    return { range, model, subject: undefined } as const
  }
  const model: Model = precise(input.quality) ? 'sam2.1-bplus' : 'edgetam'
  const anchor = input.frame
  check(frame(anchor) && start <= anchor && anchor < stop, '锚帧须在源区间内', 'invalid_range')
  check('mask' in input, '请提供锚帧的二值蒙版 mask')
  const mask = req.pixels?.[0]
  check(
    input.mask === null && mask && req.pixels?.length === 1,
    '需要有效的 mask 句柄',
    'invalid_handle',
  )
  check(
    mask.layout === 'gray8' &&
      mask.width === width &&
      mask.height === height &&
      mask.data.length === width * height,
    '需要原图尺寸的 Gray8 蒙版',
    'invalid_range',
  )
  check(mask.data.includes(255) && mask.data.every((v) => v === 0 || v === 255), '需要非空二值蒙版')
  return { range, model, subject: { anchor, alpha: new Uint8Array(mask.data) } }
}

// 倒推时每像素只暂存一位，按约 4 MiB 封成 Blob。按相反顺序逐块读取并释放。
class ReverseMasks {
  private chunks: Blob[] = []
  private pending: Uint8Array<ArrayBuffer>[] = []
  private readonly stride: number
  constructor(private size: number) {
    this.stride = Math.ceil(size / 8)
  }
  private flush() {
    this.chunks.push(new Blob(this.pending))
    this.pending = []
  }
  push(alpha: Uint8Array) {
    const packed = new Uint8Array(this.stride)
    for (let i = 0; i < this.size; i++) if (alpha[i]) packed[i >> 3] |= 1 << (i & 7)
    this.pending.push(packed)
    if (this.pending.length * this.stride >= 4 * 1024 ** 2) this.flush()
  }
  async *ascending(signal: AbortSignal) {
    if (this.pending.length) this.flush()
    while (this.chunks.length) {
      const bytes = new Uint8Array(await abortable(this.chunks.pop()!.arrayBuffer(), signal))
      for (let offset = bytes.length - this.stride; offset >= 0; offset -= this.stride) {
        const alpha = new Uint8Array(this.size)
        for (let i = 0; i < this.size; i++)
          if (bytes[offset + (i >> 3)] & (1 << (i & 7))) alpha[i] = 255
        yield alpha
      }
    }
  }
}

async function* masks(
  resources: ExecutionResources,
  { source, media, current }: Source,
  { range, model, subject }: ReturnType<typeof options>,
  { signal, toolCallId }: Pick<ToolExecutionContext, 'signal' | 'toolCallId'>,
) {
  const { start, stop, width, height } = range
  const single = stop === start + 1
  if (single && subject) {
    yield subject.alpha
    return
  }
  // 初始化也可能中途失败。取得资源即登记清理，不依赖流是否已经交付首帧。
  const releases: Array<() => void | Promise<void>> = []
  try {
    const canvas = document.createElement('canvas')
    releases.push(() => {
      canvas.width = canvas.height = 0
    })
    const engine = new MaskInference(model, !single, () => {})
    releases.push(() => engine.dispose())
    const runtime = new MediaBunnyTimelineClipRuntime('video', media, {
      timelineStartTime: start,
      timelineEndTime: stop,
      clipStartTime: start,
      clipEndTime: stop,
    })
    releases.push(() => runtime.dispose())
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法创建分割画布')
    ctx.globalCompositeOperation = 'copy'
    // 首帧推理完成前模型可能仍在加载。只统计实际推理，倒推缓存按序交付时不重复计数。
    const progress = reactive<{ percent: number | undefined }>({ percent: undefined })
    let completed = 0
    function frameDone() {
      progress.percent = (++completed / (stop - start)) * 100
    }
    const sweep = async function* (first: number, last: number, restart = false) {
      for await (const { image, index } of readFrames(runtime, source, first, last, signal)) {
        current()
        drawUpright(ctx, source, image)
        const init = !subject && index === start
        const run = () =>
          engine.infer(canvas, [], init, signal, undefined, restart && index === first)
        const data = await abortable(
          init ? initialize(engine, current, run) : Promise.resolve(run()),
          signal,
        )
        current()
        frameDone()
        yield data
      }
    }
    releases.push(startPtcProgress(toolCallId, progress, signal))
    if (!subject) {
      yield* sweep(start, stop - 1)
      return
    }
    const { anchor, alpha } = subject
    // 锚帧只用于初始化传播记忆，交付时保留调用方提供的像素。
    for await (const { image } of readFrames(runtime, source, anchor, anchor, signal)) {
      current()
      drawUpright(ctx, source, image)
      await abortable(
        initialize(engine, current, () =>
          engine.infer(canvas, [], true, signal, { kind: 'anchor', alpha }),
        ),
        signal,
      )
      current()
      frameDone()
    }
    if (start < anchor) {
      const buffer = new ReverseMasks(width * height)
      for await (const data of sweep(anchor - 1, start)) buffer.push(data)
      yield* buffer.ascending(signal)
    }
    yield alpha
    if (anchor + 1 < stop) yield* sweep(anchor + 1, stop - 1, start < anchor)
  } finally {
    await Promise.all(releases.reverse().map((release) => resources.cleanup(release)))
  }
}

export type MaskStream = {
  current: () => void
  next: number
  stop: number
  iterator: ReturnType<typeof masks>
  width: number
  height: number
}

export async function invokeMask(
  req: Request,
  resources: ExecutionResources,
  visualFile: VisualFile,
  context: Pick<ToolExecutionContext, 'signal' | 'toolCallId'>,
  verify: () => void,
): Promise<Response> {
  if (!req.stream) {
    const video = await videoSource(req.args[0], visualFile, verify, context.signal)
    const config = options(req, video)
    const { start, stop, width, height } = config.range
    const stream = {
      current: video.current,
      next: start,
      stop,
      width,
      height,
      iterator: masks(resources, video, config, context),
    }
    const id = await resources.register(
      'mask',
      req.name,
      stream,
      () => stream.iterator.return(undefined),
      verify,
    )
    return { value: config.range, streamId: id }
  }
  const { id, action } = req.stream
  const stream = resources.get('mask', req.name, id)
  if (action === 'return') {
    await resources.release('mask', req.name, id)
    return { value: undefined }
  }
  check(action === 'next', '分割流已失效', 'invalid_handle')
  try {
    stream.current()
    const result = await stream.iterator.next()
    stream.current()
    check(!result.done, '分割缺帧', 'analysis_failed')
    const { width, height } = stream
    const frame = stream.next++
    if (stream.next === stream.stop) await resources.release('mask', req.name, id)
    stream.current()
    return { value: { frame }, pixels: { width, height, layout: 'gray8', data: result.value } }
  } catch (error) {
    await resources.release('mask', req.name, id)
    stream.current()
    if (error instanceof PtcError) throw error
    throw new PtcError('analysis_failed', '分割推理或视频解码失败')
  }
}

export const segment: Handler = (ctx, req) =>
  invokeMask(req, ctx.execution.resources, visualSource(ctx), ctx.execution.tool, ctx.assertActive)

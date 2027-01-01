import { openStream, readStream } from './stream'
import type { Handler } from '../../sdk/handler'
import { reactive } from 'vue'
import type { ToolExecutionContext } from '../../../runtime/toolTypes'
import { startPtcProgress } from '../../runtime/progress'
import { rgba, pixelCount } from '@/core/asset/files/pixels'
import { MaskInference } from '../../ai/segmentation/inference'
import type { MaskPrompt, Model } from '../../ai/segmentation/input'
import { readMasks } from '../../ai/segmentation/client'
import { selectionBox } from '../../ai/tracking/segment'
import { frame } from '../../shared/frames'
import { check, record, PtcError, type Request } from '../../shared/protocol'
import { parseSubjectBox, sourceRange, videoSource } from './source'

type Source = Awaited<ReturnType<typeof videoSource>>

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
async function initialize<T>(engine: MaskInference, verify: () => void, run: () => Promise<T>) {
  try {
    return await run()
  } catch (error) {
    verify()
    if (!engine.fallback()) throw error
    return run()
  }
}

export const selectSubject: Handler = async ({ execution, assertActive: verify }, req) => {
  const { resources, signal, toolCallId } = execution
  const [first, input] = req.args
  const image = req.pixels
  check(first === null && image, '需要原始图像句柄', 'invalid_handle')
  record(input, ['points', 'box', 'quality'])
  const { width, height } = image
  const points = prompts(input, width, height)
  const model = precise(input.quality) ? 'sam2.1-bplus' : 'sam2.1-hiera-tiny'
  let slot = resources.find('selection', 'ai.selectSubject')
  if (slot?.value.model !== model) {
    if (slot) await resources.release('selection', 'ai.selectSubject', slot.id)
    verify()
    const engine = new MaskInference(model, verify)
    const id = await resources.register(
      'selection',
      'ai.selectSubject',
      engine,
      async () => engine.dispose(),
      verify,
    )
    slot = { value: engine, id }
  }
  verify()
  const engine = slot.value
  const release = startPtcProgress(toolCallId, { percent: undefined }, signal)
  try {
    const { alpha, score } = await initialize(engine, verify, () =>
      engine.select(new ImageData(rgba(image, 640 * 1024 ** 2), width, height), points, signal),
    )
    verify()
    check(typeof score === 'number' && Number.isFinite(score), '主体分数无效', 'analysis_failed')
    return {
      value: { box: selectionBox(alpha, width, height, score), score },
      pixels: { width, height, layout: 'gray8', data: alpha },
    }
  } catch {
    await resources.release('selection', 'ai.selectSubject', slot.id)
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
  const { start, stop } = sourceRange(input, duration)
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
  const mask = req.pixels
  check(input.mask === null && mask, '需要有效的 mask 句柄', 'invalid_handle')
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

async function* masks(
  { source, file }: Source,
  config: ReturnType<typeof options>,
  { signal, toolCallId }: Pick<ToolExecutionContext, 'signal' | 'toolCallId'>,
  verify: () => void,
) {
  const { start, stop, width, height } = config.range
  let frame = start
  const sample = (data: Uint8Array) => ({
    value: { frame: frame++ },
    pixels: { width, height, layout: 'gray8' as const, data },
  })
  if (config.subject && stop === start + 1) {
    yield sample(config.subject.alpha)
    return
  }
  const progress = reactive<{ percent: number | undefined }>({ percent: undefined })
  const release = startPtcProgress(toolCallId, progress, signal)
  try {
    const rows = readMasks({ file, source, ...config }, signal, verify, (percent) => {
      progress.percent = percent
    })
    for await (const alpha of rows) yield sample(alpha)
  } finally {
    release()
  }
}

export const segment: Handler = async (ctx, req) => {
  if (req.stream) return readStream(ctx, req.stream)
  const video = await videoSource(ctx, req.args[0])
  const config = options(req, video)
  return openStream(ctx, config.range, masks(video, config, ctx.execution, ctx.assertActive))
}

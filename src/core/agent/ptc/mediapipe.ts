import { reactive } from 'vue'
import { pixelCount, rgba } from '@/core/asset/files/pixels'
import { isVisionMethod, labels, type VisionMethod } from '@/core/mediapipe/catalog'
import { analyze, AnalysisFailure, preferredDelegate } from '@/core/mediapipe/client'
import type { VisionCache } from '@/core/mediapipe/cache'
import type { Config, Delegate, Items, Range } from '@/core/mediapipe/protocol'
import { versionOf } from '@/core/mediapipe/resources'
import type { ToolExecutionContext } from '../runtime/toolTypes'
import { frame } from './project'
import { startPtcProgress } from './progress'
import { argumentError, check, PtcError, record, type Request, type Response } from './protocol'
import { videoSource, type VisualFile } from './tracking'

type Source = Awaited<ReturnType<typeof videoSource>>
type Context = Pick<ToolExecutionContext, 'projectId' | 'signal' | 'toolCallId'>
const fields: Record<VisionMethod, string[]> = {
  'ai.detectFaces': ['minScore'],
  'ai.detectObjects': ['minScore', 'maxResults', 'categories'],
  'ai.faceLandmarks': ['maxFaces', 'blendshapes', 'transformationMatrix'],
  'ai.poseLandmarks': ['maxPoses', 'world'],
  'ai.handLandmarks': ['maxHands', 'world'],
  'ai.holisticLandmarks': ['world', 'blendshapes'],
}

function positive(value: unknown, key: string, fallback: number) {
  if (value === undefined) return fallback
  if (!frame(value) || value === 0 || value > 0x7fffffff)
    argumentError(key, value, '正整数（不超过 2147483647）', 'invalid_range')
  return value
}
function flag(value: unknown, key: string) {
  if (value === undefined) return false
  if (typeof value !== 'boolean') argumentError(key, value, '布尔值')
  return value
}
function configOf(name: VisionMethod, options: Record<string, unknown>): Config {
  const { minScore = 0.5, categories } = options
  if (typeof minScore !== 'number' || !(minScore >= 0 && minScore <= 1))
    argumentError('minScore', minScore, '0 到 1 之间的数字', 'invalid_range')
  switch (name) {
    case 'ai.detectFaces':
      return { name, minScore }
    case 'ai.detectObjects': {
      if (categories !== undefined) {
        check(Array.isArray(categories) && categories.length, 'categories 需要非空标签数组')
        for (const label of categories)
          if (!labels.includes(label))
            argumentError('categories', label, 'help("ai.detectObjects") 中的标签')
      }
      return {
        name,
        minScore,
        maxResults: positive(options.maxResults, 'maxResults', 10),
        categories: categories && [...new Set<string>(categories)].sort(),
      }
    }
    case 'ai.faceLandmarks':
      return {
        name,
        maxFaces: positive(options.maxFaces, 'maxFaces', 1),
        blendshapes: flag(options.blendshapes, 'blendshapes'),
        transformationMatrix: flag(options.transformationMatrix, 'transformationMatrix'),
      }
    case 'ai.poseLandmarks':
      return {
        name,
        maxPoses: positive(options.maxPoses, 'maxPoses', 1),
        world: flag(options.world, 'world'),
      }
    case 'ai.handLandmarks':
      return {
        name,
        maxHands: positive(options.maxHands, 'maxHands', 2),
        world: flag(options.world, 'world'),
      }
    case 'ai.holisticLandmarks':
      return {
        name,
        world: flag(options.world, 'world'),
        blendshapes: flag(options.blendshapes, 'blendshapes'),
      }
  }
}

function failure(error: unknown, name: VisionMethod, index?: number): never {
  if (error instanceof PtcError) throw error
  const stage = error instanceof AnalysisFailure ? error.stage : 'Worker'
  const at = index === undefined ? '' : ' 源帧 ' + index
  throw new PtcError(
    stage === '解码' ? 'decode_failed' : 'analysis_failed',
    name + at + ' ' + stage + '失败',
  )
}

function progressFor({ toolCallId, signal }: Context) {
  const progress = reactive<{ percent: number | undefined }>({ percent: undefined })
  return {
    release: startPtcProgress(toolCallId, progress, signal),
    downloading: (ratio: number) => {
      progress.percent = ratio * 10
    },
    completed: (ratio: number) => {
      progress.percent = 10 + ratio * 90
    },
  }
}

async function* samples(
  video: Source,
  config: Config,
  range: Range,
  context: Context,
  cache: VisionCache,
) {
  const { current, source, media, version } = video
  const { start, stop, step } = range
  const key = (delegate: Delegate) =>
    JSON.stringify([
      context.projectId,
      version,
      source,
      config,
      range,
      versionOf(config.name),
      delegate,
    ])
  current()
  const hit = cache.get(key(preferredDelegate))
  if (hit) {
    for (const row of hit) yield JSON.parse(row) as Items
    return
  }
  const input = { file: media.getOriFile(), source, range }
  const total = Math.ceil((stop - start) / step)
  const progress = progressFor(context)
  const candidate = cache.begin()
  const iterator = analyze(config, input, context.signal, progress.downloading, current)
  let closed = false
  let index = start
  try {
    for (let n = 1; n <= total; ++n, index += step) {
      current()
      const row = await iterator.next()
      current()
      check(
        !row.done && row.value.frame === index,
        config.name + ' 缺少源帧 ' + index,
        'decode_failed',
      )
      const { items, delegate } = row.value
      candidate.add(items)
      progress.completed(n / total)
      if (n === total) {
        closed = true
        await iterator.return(undefined)
        current()
        candidate.commit(key(delegate))
      }
      yield items
    }
  } catch (error) {
    current()
    failure(error, config.name, index)
  } finally {
    candidate.discard()
    progress.release()
    if (!closed) await iterator.return(undefined)
  }
}

export function createVisionStreams(
  visualFile: VisualFile,
  context: Context,
  verify: () => void,
  cache: VisionCache,
) {
  const streams = new Map<
    string,
    {
      name: VisionMethod
      next: number
      range: Range
      current: () => void
      controller: AbortController
      iterator: ReturnType<typeof samples>
    }
  >()
  async function close(id: string) {
    const stream = streams.get(id)
    streams.delete(id)
    stream?.controller.abort()
    await stream?.iterator.return(undefined)
  }
  async function invoke(req: Request): Promise<Response> {
    const { name } = req
    check(isVisionMethod(name))
    if (req.stream) {
      const { id, action } = req.stream
      const stream = streams.get(id)
      check(stream?.name === name, '视觉分析流已失效', 'invalid_handle')
      if (action === 'return') {
        await close(id)
        return { value: undefined }
      }
      check(action === 'next')
      try {
        stream.current()
        const row = await stream.iterator.next()
        stream.current()
        check(!row.done, '视觉分析缺帧', 'decode_failed')
        const frame = stream.next
        stream.next += stream.range.step
        if (stream.next >= stream.range.stop) await close(id)
        stream.current()
        return { value: { frame, items: row.value } }
      } catch (error) {
        await close(id)
        throw error
      }
    }
    const [first, options = {}] = req.args
    const video = typeof first === 'string'
    record(options, video ? [...fields[name], 'start', 'stop', 'step'] : fields[name])
    const config = configOf(name, options)
    if (!video) {
      const pixels = req.pixels?.[0]
      check(
        first === null && pixels && req.pixels?.length === 1,
        '需要有效的图像句柄',
        'invalid_handle',
      )
      const image = new ImageData(rgba(pixels, 640 * 1024 ** 2), pixels.width, pixels.height)
      const progress = progressFor(context)
      try {
        for await (const row of analyze(
          config,
          { image },
          context.signal,
          progress.downloading,
          verify,
        )) {
          verify()
          return { value: row.items }
        }
        throw new PtcError('analysis_failed', name + ' 未返回结果')
      } catch (error) {
        verify()
        failure(error, name)
      } finally {
        progress.release()
      }
    }
    check(!req.pixels, '视频路径不能与图像混用', 'invalid_handle')
    const source = await videoSource(first, visualFile, verify, context.signal)
    const { width, height } = source.source
    pixelCount(width, height)
    const { start = 0, stop = source.duration } = options
    const step = positive(options.step, 'step', 1)
    check(
      frame(start) && frame(stop) && start < stop && stop <= source.duration,
      '需要 0 ≤ start < stop ≤ 素材帧数',
      'invalid_range',
    )
    const range = { start, stop, step }
    const id = crypto.randomUUID()
    const controller = new AbortController()
    const signal = AbortSignal.any([context.signal, controller.signal])
    streams.set(id, {
      controller,
      name,
      next: start,
      range,
      current: source.current,
      iterator: samples(source, config, range, { ...context, signal }, cache),
    })
    return { streamId: id, value: { ...range, width, height } }
  }
  return {
    invoke,
    close,
    async dispose() {
      for (const result of await Promise.allSettled([...streams.keys()].map(close))) {
        if (result.status === 'rejected') console.warn('关闭 MediaPipe 分析流失败', result.reason)
      }
    },
  }
}

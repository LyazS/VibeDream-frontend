import { openStream, readStream } from './stream'
import type { Handler } from '../../sdk/handler'
import { reactive } from 'vue'
import { pixelCount, rgba } from '@/core/asset/files/pixels'
import { isVisionMethod, labels, type VisionMethod } from '../../ai/mediapipe/catalog'
import { analyze, AnalysisFailure } from '../../ai/mediapipe/client'
import type { Config, Range } from '../../ai/mediapipe/protocol'
import type { ToolExecutionContext } from '../../../runtime/toolTypes'
import { frame } from '../../shared/frames'
import { startPtcProgress } from '../../runtime/progress'
import { argumentError, check, PtcError, record } from '../../shared/protocol'
import { sourceRange, videoSource } from './source'

type Source = Awaited<ReturnType<typeof videoSource>>
type Context = Pick<ToolExecutionContext, 'signal' | 'toolCallId'>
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
  { source, file }: Source,
  config: Config,
  range: Range,
  context: Context,
  verify: () => void,
) {
  const { start, stop, step } = range
  const input = { file, source, range }
  const total = Math.ceil((stop - start) / step)
  const progress = progressFor(context)
  let index = start
  try {
    for await (const { frame, items } of analyze(
      config,
      input,
      context.signal,
      progress.downloading,
      verify,
    )) {
      check(frame === index, config.name + ' 缺少源帧 ' + index, 'decode_failed')
      progress.completed((1 + (index - start) / step) / total)
      yield { value: { frame, items } }
      index += step
    }
  } catch (error) {
    verify()
    failure(error, config.name, index)
  } finally {
    progress.release()
  }
}

export const vision: Handler = async (ctx, req) => {
  const { execution: context, assertActive: verify } = ctx
  const { name } = req
  check(isVisionMethod(name))
  if (req.stream) return readStream(ctx, req.stream)
  const [first, options = {}] = req.args
  const video = typeof first === 'string'
  record(options, video ? [...fields[name], 'start', 'stop', 'step'] : fields[name])
  const config = configOf(name, options)
  if (!video) {
    const pixels = req.pixels
    check(first === null && pixels, '需要有效的图像句柄', 'invalid_handle')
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
  const source = await videoSource(ctx, first)
  const { width, height } = source.source
  pixelCount(width, height)
  const step = positive(options.step, 'step', 1)
  const range = { ...sourceRange(options, source.duration), step }
  return openStream(
    ctx,
    { ...range, width, height },
    samples(source, config, range, context, verify),
  )
}

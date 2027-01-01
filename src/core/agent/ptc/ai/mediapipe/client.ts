import { abortable } from '@/core/utils/abortable'
import type { Config, Delegate, Input, Sample, Stage, VisionJob } from './protocol'
import { runTask } from '../runtime/task'
import { runStream } from '../runtime/stream'
import { AnalysisError } from '../runtime/worker'
import { loadResources } from './resources'

export const preferredDelegate: Delegate =
  import.meta.env.VITE_MEDIAPIPE_DELEGATE === 'GPU' ? 'GPU' : 'CPU'

export class AnalysisFailure extends Error {
  constructor(readonly stage: Stage) {
    super(stage + '失败')
  }
}

async function* run(job: VisionJob, signal: AbortSignal, assertActive: () => void) {
  const create = () =>
    new Worker(new URL('./mediapipe.worker.ts', import.meta.url), { type: 'module' })
  const options = {
    signal,
    assertActive,
    valid: (sample: Sample) =>
      Number.isSafeInteger(sample?.frame) &&
      sample.frame >= 0 &&
      (!('image' in job.input) || sample.frame === 0) &&
      Array.isArray(sample.items) &&
      sample.items.every(
        (item) => item !== null && typeof item === 'object' && !Array.isArray(item),
      ),
  }
  const { input, delegate } = job
  try {
    if ('image' in input) {
      const row = await runTask(create, { type: 'single', job }, options)
      yield { ...row, delegate }
      return
    }
    const { start, stop, step } = input.range
    for await (const row of runStream(create, job, Math.ceil((stop - start) / step), options)) {
      yield { ...row, delegate }
    }
  } catch (error) {
    signal.throwIfAborted()
    assertActive()
    if (error instanceof AnalysisError) {
      const stage = error.message
      if (stage === '初始化' || stage === '推理' || stage === '解码' || stage === '结果转换')
        throw new AnalysisFailure(stage)
    }
    throw new AnalysisFailure('Worker')
  }
}

export async function* analyze(
  config: Config,
  input: Input,
  signal: AbortSignal,
  progress: (ratio: number) => void,
  assertActive: () => void,
  delegate: Delegate = preferredDelegate,
) {
  signal.throwIfAborted()
  const resources = await abortable(
    loadResources(config.name, signal, (ratio) => {
      if (!signal.aborted) progress(ratio)
    }),
    signal,
  ).catch(() => {
    signal.throwIfAborted()
    assertActive()
    throw new AnalysisFailure('资源加载')
  })
  assertActive()
  let delivered = false
  try {
    for await (const sample of run({ config, input, delegate, resources }, signal, assertActive)) {
      delivered = true
      yield sample
    }
  } catch (error) {
    assertActive()
    if (
      delegate !== 'GPU' ||
      delivered ||
      !(error instanceof AnalysisFailure) ||
      (error.stage !== '初始化' && error.stage !== '推理')
    )
      throw error
    // 新 Worker 从第一帧重建时序状态，不在流中途拼接不同后端。
    yield* run({ config, input, delegate: 'CPU', resources }, signal, assertActive)
  }
}

import * as ort from 'onnxruntime-web/webgpu'
import type { Tensor } from 'onnxruntime-web'
import { loadOnnxModel, type OnnxModelRunner } from '@/core/onnx'
import { modelManifest } from '@/generated/model-manifest'
import { loadTrackingModel } from '@/core/tracking/models'
import { prepareSamInput } from '@/core/tracking/segment'
import { PortraitGpu } from './portraitGpu'
import { anchorLogits, applyCorrection, foregroundPoint, splitAnchor } from './correction'
import type { MaskJob } from './inference'
export type Memory = { features: Float32Array; pointer: Float32Array }
export type History = { anchor: Memory; previous: Memory; age: number }

type Job = MaskJob
const scope = self as unknown as {
  postMessage(data: unknown, transfer?: Transferable[]): void
  onmessage: (e: MessageEvent<Job>) => void
}
let features: Record<string, Tensor>
let cachedImage: { id: number; image: ImageData } | undefined
let initialMemory: History[] = []
let gpuError = ''
let memoryBank: History[] = []
let portraitGpu: PortraitGpu | undefined
let states: Tensor[] = []
const names = ['r1', 'r2', 'r3', 'r4']
const sessions = new Map<string, OnnxModelRunner>()
async function graph(job: Job, name: string) {
  const cached = sessions.get(name)
  if (cached) return cached
  if (job.model === 'sam2.1-hiera-tiny') {
    if (name !== 'encoder' && name !== 'decoder') throw Error('Tiny 仅支持单帧点选')
    const session = await loadTrackingModel(
      `sam2.1-hiera-tiny-${name}`,
      {
        onProgress: (progress) => scope.postMessage({ progress: { ...progress, part: name } }),
      },
      job.backend,
    )
    sessions.set(name, session)
    return session
  }
  const id = 'mask-' + job.model + (name ? '-' + job.size + '-' + name : '')
  const entry = modelManifest[id as keyof typeof modelManifest]
  if (!entry) throw Error('未配置模型 ' + id)
  const session = await loadOnnxModel(
    {
      ...entry,
      modelId: id,
      inputs: [],
      outputs: [],
      allowExtraInputs: true,
      allowExtraOutputs: true,
      executionProviders: [job.backend],
      preferredLayout: 'NCHW',
      preferredOutputLocation: job.image instanceof ImageData ? undefined : 'gpu-buffer',
      graphOptimizationLevel: 'basic',
      wasmGraphOptimizationLevel: 'all',
    },
    {
      onProgress: (progress) => scope.postMessage({ progress: { ...progress, part: name } }),
    },
  )
  if (job.backend === 'webgpu' && !sessions.size) {
    const device = await ort.env.webgpu.device
    if (!device) throw Error('WebGPU 设备初始化失败')
    if (!(job.image instanceof ImageData))
      portraitGpu = new PortraitGpu(device, job.width, job.height)
    device.lost.then(() => {
      gpuError = 'WebGPU 设备已断开'
    })
    device.addEventListener('uncapturederror', () => {
      gpuError = 'WebGPU 执行失败'
    })
  }
  sessions.set(name, session)
  return session
}
function portraitInput({ image, width, height }: Job) {
  const dims = [1, 3, height, width]
  if (!(image instanceof ImageData)) {
    if (!portraitGpu) throw Error('WebGPU 设备初始化失败')
    return ort.Tensor.fromGpuBuffer(portraitGpu.input(image), { dataType: 'float32', dims })
  }
  const size = width * height
  const src = new Float32Array(3 * size)
  const { data } = image
  for (let i = 0, p = 0; i < size; ++i, p += 4) {
    src[i] = data[p] / 255
    src[i + size] = data[p + 1] / 255
    src[i + 2 * size] = data[p + 2] / 255
  }
  return new ort.Tensor('float32', src, dims)
}

async function portrait(job: Job) {
  const session = await graph(job, '')
  const { width, height, reset } = job
  const ratio = Math.min(1, 512 / Math.max(width, height))
  if (reset || !states.length) {
    states.forEach((t) => t.dispose())
    states = names.map(() => new ort.Tensor('float32', new Float32Array(1), [1, 1, 1, 1]))
  }
  const inputs: Record<string, Tensor> = {
    src: portraitInput(job),
    downsample_ratio: new ort.Tensor('float32', Float32Array.of(ratio), [1]),
  }
  names.forEach((name, i) => {
    inputs[name + 'i'] = states[i]
  })
  const outputs = await session.run(inputs)
  Object.values(inputs).forEach((t) => t.dispose())
  states = names.map((name) => outputs[name + 'o'])
  outputs.fgr.dispose()
  try {
    const size = width * height
    if (outputs.pha.size !== size || outputs.pha.type !== 'float32') throw Error('RVM 输出无效')
    if (portraitGpu) return await portraitGpu.alpha(outputs.pha.gpuBuffer)
    const alpha = outputs.pha.data as Float32Array
    const result = new Uint8Array(size)
    for (let i = 0; i < size; i++) {
      const a = alpha[i]
      if (!Number.isFinite(a)) throw Error('RVM 输出无效')
      result[i] = Math.min(255, Math.max(0, Math.round(a * 255)))
    }
    return result
  } finally {
    outputs.pha.dispose()
  }
}
// Interpolate logits at pixel centres before thresholding, like align_corners=false.
function expand(logits: Float32Array, width: number, height: number) {
  const side = Math.sqrt(logits.length)
  const alpha = new Uint8Array(width * height)
  const row = new Float32Array(side)
  const indices = new Uint16Array(width)
  const weights = new Float32Array(width)
  for (let x = 0; x < width; x++) {
    const sx = Math.max(0, Math.min(side - 1, ((x + 0.5) * side) / width - 0.5))
    indices[x] = Math.min(side - 2, Math.floor(sx))
    weights[x] = sx - indices[x]
  }
  for (let y = 0; y < height; y++) {
    const sy = Math.max(0, Math.min(side - 1, ((y + 0.5) * side) / height - 0.5))
    const top = Math.min(side - 2, Math.floor(sy))
    const t = sy - top
    for (let j = 0; j < side; j++) {
      const k = top * side + j
      row[j] = logits[k] * (1 - t) + logits[k + side] * t
    }
    for (let x = 0; x < width; x++) {
      const k = indices[x],
        u = weights[x]
      if (row[k] * (1 - u) + row[k + 1] * u > 0) alpha[y * width + x] = 255
    }
  }
  return alpha
}

function tensor(data: Float32Array, ...dims: number[]) {
  return new ort.Tensor('float32', data, dims)
}

function preprocess({ data, width, height }: ImageData) {
  const n = width * height
  const rgb = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    rgb[i] = (data[4 * i] / 255 - 0.485) / 0.229
    rgb[i + n] = (data[4 * i + 1] / 255 - 0.456) / 0.224
    rgb[i + n * 2] = (data[4 * i + 2] / 255 - 0.406) / 0.225
  }
  return tensor(rgb, 1, 3, height, width)
}

async function condition(job: Job, { anchor, previous, age }: History) {
  const attn = await graph(job, 'attention')
  const pointers = new Float32Array(512)
  pointers.set(anchor.pointer)
  pointers.set(previous.pointer, 256)
  const memory = (a: Float32Array) => tensor(a, a.length / 64, 1, 64)
  const feeds = {
    raw: features.raw,
    anchor: memory(anchor.features),
    previous: memory(previous.features),
    pointers: tensor(pointers, 2, 256),
    age: tensor(Float32Array.of(age), 1),
  }
  try {
    return (await attn.run(feeds)).conditioned
  } finally {
    feeds.anchor.dispose()
    feeds.previous.dispose()
    feeds.pointers.dispose()
    feeds.age.dispose()
  }
}

// Official dynamic multimask stability criterion for two or more prompts.
function choose(masks: Float32Array, scores: Float32Array, multiple: boolean) {
  if (!scores.every(Number.isFinite) || masks.length !== scores.length * 256 * 256)
    throw Error('模型候选输出无效')
  // Tiny 已将单选和多选候选分成两个输出。B+ 与 EdgeTAM 在第 0 位保留单选。
  if (scores.length === 1) return 0
  if (scores.length !== 3 && scores.length !== 4) throw Error('模型分数无效')
  if (multiple) {
    let intersection = 0,
      union = 0
    for (let i = 0; i < masks.length / 4; i++) {
      if (masks[i] > 0.05) intersection++
      if (masks[i] > -0.05) union++
    }
    if (intersection >= 0.98 * union) return 0
  }
  let best = scores.length - 3
  for (let i = best + 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i
  return best
}

async function decodeTiny(job: Job) {
  const decoder = await graph(job, 'decoder')
  const count = job.points.length
  const xy = new Float32Array(count * 2)
  const ids = new Float32Array(count)
  job.points.forEach(({ x, y, label }, i) => {
    xy[2 * i] = x * job.size
    xy[2 * i + 1] = y * job.size
    ids[i] = label
  })
  const point = tensor(xy, 1, count, 2)
  const labels = tensor(ids, 1, count)
  const out = await decoder.run({ ...features, point, point_labels: labels })
  try {
    const prefix = count === 1 ? 'multimask' : 'single'
    const masks = out[prefix + '_masks'].data as Float32Array
    const scores = out[prefix + '_iou'].data as Float32Array
    const index = choose(masks, scores, false)
    const area = masks.length / scores.length
    const mask = masks.subarray(index * area, (index + 1) * area)
    if (!mask.every(Number.isFinite)) throw Error('模型输出无效')
    return { alpha: expand(mask, job.width, job.height), score: scores[index] }
  } finally {
    point.dispose()
    labels.dispose()
    Object.values(out).forEach((t) => t.dispose())
  }
}

async function decodeObject(job: Job, initial: Tensor, points: Job['points'], history?: History) {
  const decoder = await graph(job, 'decoder')
  const raw = history ? await condition(job, history) : features.raw
  const count = history ? 2 : points.length + 1
  const xy = new Float32Array(count * 2)
  const ids = new Float32Array(count).fill(-1)
  if (!history)
    points.forEach(({ x, y, label }, i) => {
      xy[i * 2] = x * job.size
      xy[i * 2 + 1] = y * job.size
      // 排除修正先定位想去掉的区域，再从原蒙版扣除。
      ids[i] = job.prior?.kind === 'subtract' ? 1 : label
    })
  const feeds = {
    raw,
    fine: features.fine,
    mid: features.mid,
    initial,
    points: tensor(xy, 1, count, 2),
    labels: tensor(ids, 1, count),
  }
  const out = await decoder.run(feeds)
  feeds.points.dispose()
  feeds.labels.dispose()
  if (history) raw.dispose()
  const masks = out.masks.data as Float32Array
  const scores = out.scores.data as Float32Array
  const multi = !history && points.length > 1
  const idx = choose(masks, scores, multi)
  const side = job.size / 4
  const area = side * side
  if (masks.length !== 4 * area) throw Error('模型蒙版与推理尺寸不匹配')
  const mask: Float32Array = masks.slice(idx * area, (idx + 1) * area)
  const presence = Number(out.presence.data[0])
  if (!mask.every(Number.isFinite) || !Number.isFinite(presence)) {
    throw Error('模型输出无效')
  }

  if (job.video && presence <= 0) mask.fill(-1024)
  const token = multi ? 0 : idx
  const pointer = (out.ptrs.data as Float32Array).slice(token * 256, (token + 1) * 256)
  const score = scores[idx]
  const presenceDims = out.presence.dims
  Object.values(out).forEach((t) => t.dispose())
  return { mask, pointer, presence, presenceDims, score }
}

async function remember(
  job: Job,
  initial: Tensor,
  decoded: Awaited<ReturnType<typeof decodeObject>>,
  history?: History,
): Promise<History> {
  const memory = await graph(job, 'memory')
  const side = job.size / 4
  const inputs: Record<string, Tensor> = {
    raw: features.raw,
    mask: tensor(decoded.mask, 1, 1, side, side),
    initial,
  }
  if (memory.inputNames.includes('presence'))
    inputs.presence = tensor(Float32Array.of(decoded.presence), ...decoded.presenceDims)
  try {
    const encoded = await memory.run(inputs)
    const next = {
      features: (encoded.memory.data as Float32Array).slice(),
      pointer: decoded.pointer,
    }
    encoded.memory.dispose()
    return { anchor: history?.anchor ?? next, previous: next, age: (history?.age ?? 0) + 1 }
  } finally {
    inputs.mask.dispose()
    inputs.presence?.dispose()
  }
}

function sameImage(input: ImageData, id?: number) {
  if (!cachedImage || cachedImage.id !== id) return false
  const { width, height, data } = cachedImage.image
  if (width !== input.width || height !== input.height) return false
  for (let i = 0; i < data.length; i++) if (data[i] !== input.data[i]) return false
  return true
}

async function objectMask(job: Job) {
  if (job.reset) {
    memoryBank = []
    initialMemory = []
  }
  if (job.restart) {
    if (!initialMemory.length) throw Error('缺少锚帧记忆')
    memoryBank = initialMemory.slice()
  }
  const { prior, width, height } = job
  if (prior && (!job.reset || prior.alpha.length !== width * height)) throw Error('无效的起始蒙版')
  const encoder = await graph(job, 'encoder')
  const input = job.image
  if (!(input instanceof ImageData)) throw Error('主体输入无效')
  // 句柄只在所属 PTC 会话内有效。换帧或像素有变化时丢弃上一帧特征。
  if (!sameImage(input, job.imageId)) {
    if (features) Object.values(features).forEach((t) => t.dispose())
    cachedImage = undefined
    const image =
      job.imageId === undefined
        ? preprocess(input)
        : tensor(prepareSamInput(input), 1, 3, job.size, job.size)
    features = await encoder.run({ image })
    image.dispose()
    if (job.imageId !== undefined) cachedImage = { id: job.imageId, image: input }
  }
  if (job.model === 'sam2.1-hiera-tiny') return decodeTiny(job)
  const initial = tensor(Float32Array.of(memoryBank.length ? 0 : 1), 1)
  try {
    if (memoryBank.length) {
      // 多个选区共享当帧图像特征，各自做注意力、解码和记忆更新。
      let combined: Uint8Array | undefined
      for (const [i, history] of memoryBank.entries()) {
        const decoded = await decodeObject(job, initial, [], history)
        memoryBank[i] = await remember(job, initial, decoded, history)
        const region = expand(decoded.mask, width, height)
        if (!combined) combined = region
        else for (let j = 0; j < region.length; j++) combined[j] |= region[j]
      }
      return combined!
    }
    if (prior?.kind === 'anchor' && !job.points.length) {
      // 只用内部点获取指针，记忆和交付均以传入的二值蒙版为准。
      const side = job.size / 4
      const mask = anchorLogits(prior.alpha, width, height, side)
      const point = foregroundPoint(mask, side)
      if (!point) throw Error('锚帧选区太小')
      const subject = await decodeObject(job, initial, [point])
      memoryBank.push(await remember(job, initial, { ...subject, mask, presence: 1 }))
      return prior.alpha
    }
    const decoded = await decodeObject(job, initial, job.points)
    const result = expand(decoded.mask, width, height)
    if (job.imageId !== undefined) return { alpha: result, score: decoded.score }
    if (prior && prior.kind !== 'anchor') return applyCorrection(result, prior)
    if (!job.video) return result
    if (!prior || result.every((a, i) => a === prior.alpha[i])) {
      // 标注能精确还原时沿用原始 logits，避免不必要的量化。
      memoryBank.push(await remember(job, initial, decoded))
      return result
    }
    const side = job.size / 4
    const logits = anchorLogits(prior.alpha, width, height, side)
    for (const mask of splitAnchor(logits, side, job.points)) {
      const point = foregroundPoint(mask, side)
      const subject = point ? await decodeObject(job, initial, [point]) : decoded
      memoryBank.push(await remember(job, initial, { ...subject, mask, presence: point ? 1 : -1 }))
    }
    return prior.alpha
  } finally {
    initial.dispose()
  }
}
scope.onmessage = async ({ data }) => {
  try {
    if (gpuError) throw Error(gpuError)
    const result = await (data.model.startsWith('rvm-') ? portrait(data) : objectMask(data))
    // 记忆按帧替换，保留初始化时的不可变张量，使另一方向从同一状态开始。
    if (data.reset && data.video) initialMemory = memoryBank.slice()
    const reply = result instanceof Uint8Array ? { alpha: result } : result
    if (gpuError) throw Error(gpuError)
    scope.postMessage(reply, [reply.alpha.buffer])
  } catch (error) {
    scope.postMessage({ error: String(error) })
  } finally {
    if (!(data.image instanceof ImageData)) data.image.close()
  }
}

import { isVisionMethod } from '../../../mediapipe/catalog'
import type { Pixels } from '@/core/asset/files'
import type { NDArrayCore } from 'numpy-ts/core'
import { check, PtcError, type Request, type Response } from '../shared/protocol'
import { validateCompute } from './validateCompute'
import { previewArray } from './debugArray'
import { mediaLimit, MiB } from '../shared/memory'
import { computeSignatures, type ComputeMethod } from '../shared/computeManifest'

type Resource = Pixels | NDArrayCore
type Slot = { path: string[]; id: number }
type Extra = Pick<Request, 'timeline' | 'writer' | 'stream' | 'listRefs'> & { slots: Slot[] }
export const isImage = (v: unknown): v is Pixels =>
  !!v && typeof v === 'object' && 'layout' in v && 'data' in v && ArrayBuffer.isView(v.data)
export const isND = (v: unknown): v is NDArrayCore =>
  !!v && typeof v === 'object' && 'shape' in v && 'data' in v && ArrayBuffer.isView(v.data)
// 常驻像素与数组按共享视图去重。临时工作空间按运算预估，不计作常驻内存。
const scratch = 512 * MiB

/** 每个 Worker 一份。只传递不可伪造的引用，跨线程只传像素和 NPY 的结构化副本。 */
export function createCompute(call: (request: Request) => Promise<Response>) {
  const resources = new Map<number, Resource>()
  const modules = new Set<string>()
  let next = 0
  const usage = () => {
    // numpy-ts 视图共享同一个 TypedArray，独立数组也可能来自同一块 Wasm 堆。
    const buffers = new Set([...resources.values()].map((r) => r.data))
    return {
      modules: [...modules],
      mediaBytes: [...buffers].reduce((sum, b) => sum + b.byteLength, 0),
    }
  }
  function reserve(bytes: number) {
    check(
      Number.isSafeInteger(bytes) && bytes >= 0 && bytes + usage().mediaBytes <= scratch,
      '计算资源不足，请释放不用的句柄',
      'memory_exceeded',
    )
  }
  const drop = (id: number) => {
    resources.delete(id)
  }
  function pack(v: unknown, frame = false): unknown {
    if (Array.isArray(v)) return v.map((value) => pack(value))
    if (isImage(v) || isND(v)) {
      const id = ++next
      resources.set(id, v)
      if (isImage(v))
        return { kind: 'image', id, frame, layout: v.layout, width: v.width, height: v.height }
      return { kind: 'array', id, meta: { shape: v.shape, dtype: v.dtype, size: v.size } }
    }
    if (typeof v === 'number') check(Number.isFinite(v), '结果不是有限数', 'invalid_value')
    if (typeof v === 'bigint') return Number(v)
    return v
  }
  async function run(
    name: Request['name'] | ComputeMethod,
    args: unknown[],
    refs: Request['refs'],
    extra: Extra,
  ) {
    const previous = next
    try {
      const { slots, ...options } = extra
      const inputs = slots.map(({ id, path }) => {
        const item = resources.get(id)
        check(item, '句柄无效或已释放', 'invalid_handle')
        check(path.length === 1 || path.length === 2, '句柄位置错误', 'invalid_handle')
        if (name === 'ai.segmentSubject' && path[0] === '1' && path[1] === 'mask') {
          const options = args[1]
          check(
            options &&
              typeof options === 'object' &&
              'mask' in options &&
              options.mask === null &&
              isImage(item),
            '需要蒙版 Mat',
            'invalid_handle',
          )
          return item
        }
        let parent = args
        for (let i = 0; i < path.length - 1; i++) {
          const part = parent[Number(path[i])]
          check(Array.isArray(part), '需要句柄数组')
          parent = part
        }
        const index = Number(path.at(-1))
        check(
          Number.isSafeInteger(index) && parent[index] === null,
          '无效的句柄参数',
          'invalid_handle',
        )
        parent[index] = item
        return item
      })
      if (Object.hasOwn(computeSignatures, name)) {
        validateCompute(name, args)
        let result: unknown
        if (name === 'cv.release' || name === 'np.release') {
          check(
            slots.length === 1 && (name === 'cv.release' ? isImage(args[0]) : isND(args[0])),
            '释放的类型不匹配',
            'invalid_handle',
          )
          drop(slots[0]!.id)
          return {}
        }
        if (name.startsWith('np.')) {
          modules.add('np')
          result = (await import('./numeric')).numeric(name.slice(3), args, reserve)
        } else {
          modules.add('cv')
          result = await (await import('./vision')).vision(name.slice(3), args, reserve)
        }
        const packed = pack(result)
        check(
          usage().mediaBytes <= mediaLimit,
          `媒体与数组超过 ${mediaLimit / MiB} MiB`,
          'memory_exceeded',
        )
        return name === 'np.tolist'
          ? { value: (packed as { list: unknown }).list }
          : { resources: packed }
      }
      const req: Request = { name: name as Request['name'], args, refs, ...options }
      if (
        isVisionMethod(name) &&
        !options.stream &&
        (inputs.length || typeof args[0] !== 'string')
      ) {
        const image = args[0]
        check(
          inputs.length === 1 &&
            slots[0]?.path.length === 1 &&
            slots[0].path[0] === '0' &&
            isImage(image),
          '需要 Frame、Mat 或视频路径',
          'invalid_handle',
        )
        req.pixels = [image]
        req.args = [null, ...args.slice(1)]
      } else if (name === 'ai.selectSubject') {
        const [image, prompt] = args
        check(
          inputs.length === 1 && isImage(image),
          'selectSubject 需要 Frame 或 Mat',
          'invalid_handle',
        )
        req.pixels = [image]
        req.imageId = slots[0]!.id
        req.args = [null, prompt]
      } else if (name === 'ai.segmentSubject' && inputs.length) {
        const mask = inputs[0]
        check(
          inputs.length === 1 && slots[0]?.path[1] === 'mask' && isImage(mask),
          '需要蒙版 Mat',
          'invalid_handle',
        )
        req.pixels = [mask]
      } else if (name === 'outputImage') {
        const [caption, image] = args
        check(
          args.length === 2 && typeof caption === 'string' && caption.trim(),
          'outputImage 需要非空字符串 caption 和一张图像',
        )
        check(isImage(image), 'outputImage 仅接受 Frame 或 Mat', 'invalid_content_type')
        req.pixels = [image]
        req.args = [caption, null]
      } else if (inputs.length) {
        const writing = name === 'fs.write'
        check(
          inputs.length === 1 &&
            (writing || (name === 'fs.createVideo' && options.writer?.action === 'write')) &&
            args[writing ? 1 : 0] === inputs[0],
          '该操作不接受句柄',
          'invalid_content_type',
        )
        const input = inputs[0]!
        if (isImage(input)) req.pixels = [input]
        else {
          check(writing, '视频只接受图像', 'invalid_content_type')
          req.array = (await import('./numeric')).toNumeric(input)
        }
        req.args = writing ? [args[0], null] : [null]
      }
      const response = await call(req)
      if ('error' in response) return response
      if (response.pixels) {
        check(
          usage().mediaBytes + response.pixels.data.byteLength <= mediaLimit,
          '图像超过可用资源',
          'memory_exceeded',
        )
        const resources = pack(response.pixels, response.pixels.layout === 'rgba8')
        if (name === 'ai.selectSubject' || options.stream)
          return { value: response.value, resources }
        return { resources }
      }
      if (response.array) {
        check(
          usage().mediaBytes + response.array.data.byteLength <= mediaLimit,
          '数组超过可用资源',
          'memory_exceeded',
        )
        modules.add('np')
        return { resources: pack((await import('./numeric')).fromNumeric(response.array)) }
      }
      return response
    } catch (e) {
      for (let n = previous + 1; n <= next; n++) drop(n)
      return {
        error: {
          tool: name,
          ...(e instanceof PtcError && e.issue),
          code: e instanceof PtcError ? e.code : 'invalid_arguments',
          message: e instanceof Error ? e.message.slice(0, 300) : '计算参数错误',
        },
      }
    }
  }
  function memory() {
    let images = 0
    for (const v of resources.values()) if (isImage(v)) images++
    return { images, arrays: resources.size - images, mediaBytes: usage().mediaBytes }
  }
  function inspectArray(id: number) {
    const a = resources.get(id)
    check(isND(a), '需要有效的数组句柄', 'invalid_handle')
    return previewArray(a)
  }
  return { run, drop, usage, memory, inspectArray }
}

import { isVisionMethod } from '@/core/agent/ptc/ai/mediapipe/catalog'
import { validateArray } from '@/core/asset/files/npy'
import { pixelCount } from '@/core/asset/files/pixels'
import { frame } from '../shared/frames'
import { signatures } from '../shared/sdk.generated'
import { check, record, type Request } from '../shared/protocol'
import type { ValidatedInput } from './handler'

function refs(value: unknown) {
  return (
    Array.isArray(value) && value.every((n) => n === null || (Number.isSafeInteger(n) && n > 0))
  )
}

/** 仅在注册表匹配后调用。私有句柄的类型和方法归属由本次执行的资源表核对。 */
export function validateRequest(req: Request): ValidatedInput {
  const { name, args, writer, stream, pixels, array, timeline } = req
  const { min, max } = signatures[name]
  record(req, ['name', 'args', 'refs', 'writer', 'stream', 'pixels', 'array', 'timeline'])
  check(Array.isArray(args) && refs(req.refs))
  if (name === 'clip.remove') check(args[0] === null && req.refs.length > 0)
  else check(req.refs.length <= 2)
  check(
    timeline === undefined ||
      (typeof timeline === 'boolean' &&
        (!timeline || (name === 'media.readVisual' && args[0] === null))),
  )
  if (stream !== undefined) {
    record(stream, ['action', 'id'])
    check(
      writer === undefined &&
        pixels === undefined &&
        array === undefined &&
        req.refs.every((ref) => ref === null) &&
        !args.length &&
        typeof stream.id === 'string' &&
        stream.id &&
        (stream.action === 'next' || stream.action === 'return') &&
        (name === 'ai.segmentSubject' || name === 'ai.segmentPortrait' || isVisionMethod(name)),
    )
  } else if (writer !== undefined) {
    record(writer, ['action', 'id'])
    check(
      name === 'fs.createVideo' &&
        req.refs.every((ref) => ref === null) &&
        typeof writer.id === 'string' &&
        writer.id &&
        (writer.action === 'write'
          ? args.length === 1 && args[0] === null && !!pixels
          : (writer.action === 'close' || writer.action === 'abort') && !args.length && !pixels),
    )
  } else check(args.length >= min && (max === null || args.length <= max))
  if (name === 'ai.detectBeats' || name === 'ai.analyzeMusic') {
    check(
      req.refs.every((ref) => ref === null),
      '音频分析不接受快照',
    )
    check(
      typeof args[0] === 'string' && args[0].startsWith('/'),
      '需要工程绝对路径',
      'path_invalid',
    )
    if (args.length > 1) {
      record(args[1], ['start', 'stop'])
      const { start = 0, stop } = args[1]
      check(
        frame(start) && (stop === undefined || (frame(stop) && start < stop)),
        '需要整数源帧，且 0 ≤ start < stop',
        'invalid_range',
      )
    }
  }
  if (array !== undefined) {
    check(
      array && name === 'fs.write' && args[1] === null && !pixels && ArrayBuffer.isView(array.data),
    )
    validateArray(array)
  }
  if (pixels !== undefined) {
    check(
      pixels && typeof pixels === 'object' && !Array.isArray(pixels),
      '需要完整图像',
      'invalid_handle',
    )
    check(
      ((name === 'fs.write' || name === 'outputImage') && args[1] === null) ||
        writer?.action === 'write' ||
        (name === 'ai.segmentSubject' && typeof args[0] === 'string') ||
        ((name === 'ai.selectSubject' || isVisionMethod(name)) && args[0] === null),
    )
    const { width, height, layout, data } = pixels
    check(
      (layout === 'rgba8' || layout === 'gray8') &&
        (data instanceof Uint8Array || data instanceof Uint8ClampedArray) &&
        data.length === pixelCount(width, height) * (layout === 'rgba8' ? 4 : 1),
      '像素尺寸或布局不符',
      'invalid_content_type',
    )
  }
  if (name === 'outputImage' || name === 'ai.selectSubject')
    check(pixels, '缺少图像', 'invalid_handle')
  return req
}

import { isVisionMethod } from '@/core/mediapipe/catalog'
import { validateArray } from '@/core/asset/files/npy'
import { pixelCount } from '@/core/asset/files/pixels'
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
  const { name, args, writer, stream, pixels, array, listRefs, timeline, imageId } = req
  const { min, max } = signatures[name]
  record(req, [
    'name',
    'args',
    'refs',
    'writer',
    'stream',
    'pixels',
    'array',
    'listRefs',
    'timeline',
    'imageId',
  ])
  check(Array.isArray(args) && refs(req.refs) && req.refs.length <= 2)
  check(
    timeline === undefined ||
      (typeof timeline === 'boolean' &&
        (!timeline || (name === 'media.readVisual' && args[0] === null))),
  )
  check(
    listRefs === undefined ||
      (name === 'clip.remove' &&
        refs(listRefs) &&
        Array.isArray(args[0]) &&
        listRefs.length === args[0].length),
  )
  check(
    imageId === undefined ||
      (name === 'ai.selectSubject' && Number.isSafeInteger(imageId) && imageId > 0),
  )
  if (stream !== undefined) {
    record(stream, ['action', 'id'])
    check(
      writer === undefined &&
        pixels === undefined &&
        array === undefined &&
        imageId === undefined &&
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
  if (array !== undefined) {
    check(
      array && name === 'fs.write' && args[1] === null && !pixels && ArrayBuffer.isView(array.data),
    )
    validateArray(array)
  }
  if (pixels !== undefined) {
    check(
      Array.isArray(pixels) && pixels.length === 1 && pixels[0],
      '需要完整图像',
      'invalid_handle',
    )
    check(
      ((name === 'fs.write' || name === 'outputImage') && args[1] === null) ||
        writer?.action === 'write' ||
        (name === 'ai.segmentSubject' && typeof args[0] === 'string') ||
        ((name === 'ai.selectSubject' || isVisionMethod(name)) && args[0] === null),
    )
    const { width, height, layout, data } = pixels[0]
    check(
      (layout === 'rgba8' || layout === 'gray8') &&
        (data instanceof Uint8Array || data instanceof Uint8ClampedArray) &&
        data.length === pixelCount(width, height) * (layout === 'rgba8' ? 4 : 1),
      '像素尺寸或布局不符',
      'invalid_content_type',
    )
  }
  if (name === 'ai.selectSubject') check(imageId !== undefined, '缺少图像标识', 'invalid_handle')
  if (name === 'outputImage' || name === 'ai.selectSubject')
    check(pixels, '缺少图像', 'invalid_handle')
  return req
}

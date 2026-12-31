import { abortable } from '@/core/utils/abortable'
import type { InputFormat } from 'mediabunny'
import type { MediaFormatCategory } from '../definitions/mediaFormats'
import type { AssetFileInput } from '../types'

export interface MediaInfo {
  width?: number
  height?: number
  seconds?: number
  hasAudio?: boolean
  frames?: number
  fps?: number
}

const bitmaps = new WeakMap<File, WeakRef<ImageBitmap>>()
export function takeInspectedBitmap(file: File) {
  const bitmap = bitmaps.get(file)?.deref()
  bitmaps.delete(file)
  return bitmap?.width ? bitmap : undefined
}
const inspected = new WeakMap<File, MediaInfo>()

export async function inspectMedia(
  input: AssetFileInput,
  id: string,
  category: MediaFormatCategory,
) {
  const { file, signal } = input
  signal?.throwIfAborted()
  const previous = inspected.get(file)
  if (previous) return previous
  const info =
    category === 'image'
      ? await inspectImage(input, id)
      : await inspectContainer(file, id, category, signal)
  if (signal?.aborted) {
    takeInspectedBitmap(file)?.close()
    signal.throwIfAborted()
  }
  inspected.set(file, info)
  return info
}

async function inspectImage(input: AssetFileInput, id: string): Promise<MediaInfo> {
  const { file, signal } = input
  // 部分浏览器会容错解码缺失结束标记的图片。
  const tail = new Uint8Array(await abortable(file.slice(-12).arrayBuffer(), signal))
  if (
    (id === 'png' &&
      ![0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130].every((b, i) => tail[i] === b)) ||
    ((id === 'jpeg' || id === 'jpg') && (tail.at(-2) !== 255 || tail.at(-1) !== 217)) ||
    (id === 'gif' && tail.at(-1) !== 59)
  )
    throw new Error('图片被截断')
  if (id === 'webp' || id === 'bmp') {
    const size = new DataView(await abortable(file.slice(0, 12).arrayBuffer(), signal)).getUint32(
      id === 'bmp' ? 2 : 4,
      true,
    )
    if (size + (id === 'webp' ? 8 : 0) !== file.size) throw new Error('图片长度不符')
  }
  signal?.throwIfAborted()
  const image = await abortable(
    openImage(file, id === 'svg', input.checkImageSize, signal),
    signal,
    (late) => late.close(),
  )
  if (!image.width || !image.height || image.width * image.height > 40_000_000) {
    image.close()
    throw new Error('图片尺寸无效或超过 4000 万像素')
  }
  if (signal?.aborted) {
    image.close()
    signal.throwIfAborted()
  }
  bitmaps.set(file, new WeakRef(image))
  return { width: image.width, height: image.height }
}

export async function openImage(
  blob: Blob,
  svg: boolean,
  checkSize?: AssetFileInput['checkImageSize'],
  signal?: AbortSignal,
) {
  if (!svg) return createImageBitmap(blob)
  const url = URL.createObjectURL(blob.slice(0, blob.size, 'image/svg+xml'))
  try {
    const image = new Image()
    image.src = url
    await abortable(image.decode(), signal)
    signal?.throwIfAborted()
    // 只有 viewBox 的 SVG 没有固定像素尺寸，位图解码需要显式传入浏览器算出的画幅。
    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height || width * height > 40_000_000)
      throw new Error('图片尺寸无效或超过 4000 万像素')
    checkSize?.(width, height)
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法为 SVG 创建画布')
    ctx.drawImage(image, 0, 0, width, height)
    return canvas.transferToImageBitmap()
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function inspectContainer(
  file: File,
  id: string,
  category: 'video' | 'audio',
  signal?: AbortSignal,
): Promise<MediaInfo> {
  const {
    Input,
    ALL_FORMATS,
    BlobSource,
    EncodedPacketSink,
    WEBM,
    MATROSKA,
    MP4,
    QTFF,
    ADTS,
    MP3,
  } = await abortable(import('mediabunny'), signal)
  // EBML、ISO BMFF 等共享签名，交给对应的容器解析器进一步区分。
  const expected = new Map<string, InputFormat>([
    ['webm', WEBM],
    ['mkv', MATROSKA],
    ['mp4', MP4],
    ['m4v', MP4],
    ['m4a', MP4],
    ['3gp', MP4],
    ['mov', QTFF],
    ['mp3', MP3],
    ['aac', ADTS],
  ] as const)
  signal?.throwIfAborted()
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const container = await abortable(input.getFormat(), signal)
    if (expected.has(id) && expected.get(id) !== container)
      throw new Error('媒体容器与扩展名不匹配')
    const track =
      category === 'video'
        ? await abortable(input.getPrimaryVideoTrack(), signal)
        : await abortable(input.getPrimaryAudioTrack(), signal)
    if (!track) throw new Error('媒体容器缺少适用的流')
    signal?.throwIfAborted()
    const packet = await abortable(new EncodedPacketSink(track).getFirstPacket(), signal)
    if (!packet?.byteLength) throw new Error('媒体流为空')
    const seconds = await abortable(track.computeDuration(), signal)
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('媒体时长无效')
    if (!track.isVideoTrack()) return { seconds, hasAudio: true }
    const width = await abortable(track.getDisplayWidth(), signal),
      height = await abortable(track.getDisplayHeight(), signal)
    if (!width || !height) throw new Error('视频尺寸无效')
    return {
      width,
      height,
      seconds,
      hasAudio: !!(await abortable(input.getPrimaryAudioTrack(), signal)),
    }
  } finally {
    input.dispose()
  }
}

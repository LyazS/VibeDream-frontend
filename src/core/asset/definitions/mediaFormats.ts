import type { AssetFormatDefinition } from '@/core/asset/types'
import { inspectMedia } from '../files/probe'
import { sniffFileSignature } from '@/core/asset/registry'

export type MediaFormatCategory = 'video' | 'audio' | 'image'

export interface MediaFormatDefinition extends AssetFormatDefinition {
  family: 'media'
  category: MediaFormatCategory
}

const MB = 1024 * 1024

function createMediaFormat(
  id: string,
  category: MediaFormatCategory,
  extensions: string[],
  mimeTypes: string[],
  maxBytes: number,
  capabilities: AssetFormatDefinition['capabilities'],
): MediaFormatDefinition {
  return {
    id: `media.${id}`,
    family: 'media',
    category,
    capabilities,
    extensions,
    mimeTypes,
    maxBytes,
    sniff: (prefix) => sniffFileSignature(`media.${id}`, prefix),
    async validateImport(input) {
      if (input.file.size === 0) throw new Error('媒体文件为空')
      if (input.file.size > maxBytes) {
        throw new Error(`媒体文件超过大小限制: ${Math.floor(maxBytes / MB)} MB`)
      }
      await inspectMedia(input, id, category)
    },
    async readMetadata(input) {
      const info = await inspectMedia(input, id, category)
      return {
        mediaType: category,
        info,
        ...(info.seconds ? { duration: Math.round(info.seconds * 30) } : {}),
      }
    },
  }
}

export const MEDIA_FORMATS: readonly MediaFormatDefinition[] = [
  createMediaFormat('mp4', 'video', ['.mp4'], ['video/mp4'], 1024 * MB, [
    'preview.media',
    'timeline.visual',
    'timeline.audio',
  ]),
  createMediaFormat('m4v', 'video', ['.m4v'], ['video/x-m4v'], 1024 * MB, [
    'preview.media',
    'timeline.visual',
    'timeline.audio',
  ]),
  createMediaFormat('mov', 'video', ['.mov'], ['video/mov', 'video/quicktime'], 1024 * MB, [
    'preview.media',
    'timeline.visual',
    'timeline.audio',
  ]),
  createMediaFormat('webm', 'video', ['.webm'], ['video/webm'], 1024 * MB, [
    'preview.media',
    'timeline.visual',
    'timeline.audio',
  ]),
  createMediaFormat('mkv', 'video', ['.mkv'], ['video/x-matroska'], 1024 * MB, [
    'preview.media',
    'timeline.visual',
    'timeline.audio',
  ]),
  createMediaFormat('avi', 'video', ['.avi'], ['video/avi'], 1024 * MB, [
    'preview.media',
    'timeline.visual',
    'timeline.audio',
  ]),
  createMediaFormat('wmv', 'video', ['.wmv'], ['video/wmv', 'video/x-ms-wmv'], 1024 * MB, [
    'preview.media',
    'timeline.visual',
    'timeline.audio',
  ]),
  createMediaFormat('flv', 'video', ['.flv'], ['video/flv', 'video/x-flv'], 1024 * MB, [
    'preview.media',
    'timeline.visual',
    'timeline.audio',
  ]),
  createMediaFormat('3gp', 'video', ['.3gp'], ['video/3gpp'], 1024 * MB, [
    'preview.media',
    'timeline.visual',
    'timeline.audio',
  ]),
  createMediaFormat('ogg', 'audio', ['.ogg'], ['audio/ogg', 'video/ogg'], 512 * MB, [
    'preview.media',
    'timeline.audio',
  ]),
  createMediaFormat('mp3', 'audio', ['.mp3'], ['audio/mpeg'], 512 * MB, [
    'preview.media',
    'timeline.audio',
  ]),
  createMediaFormat('wav', 'audio', ['.wav'], ['audio/wav'], 512 * MB, [
    'preview.media',
    'timeline.audio',
  ]),
  createMediaFormat('aac', 'audio', ['.aac'], ['audio/aac'], 512 * MB, [
    'preview.media',
    'timeline.audio',
  ]),
  createMediaFormat('flac', 'audio', ['.flac'], ['audio/flac'], 512 * MB, [
    'preview.media',
    'timeline.audio',
  ]),
  createMediaFormat('m4a', 'audio', ['.m4a'], ['audio/mp4'], 512 * MB, [
    'preview.media',
    'timeline.audio',
  ]),
  createMediaFormat('wma', 'audio', ['.wma'], ['audio/x-ms-wma'], 512 * MB, [
    'preview.media',
    'timeline.audio',
  ]),
  createMediaFormat('png', 'image', ['.png'], ['image/png'], 256 * MB, [
    'preview.media',
    'timeline.visual',
    'package.file',
  ]),
  createMediaFormat('jpg', 'image', ['.jpg'], ['image/jpeg', 'image/jpg'], 256 * MB, [
    'preview.media',
    'timeline.visual',
    'package.file',
  ]),
  createMediaFormat('jpeg', 'image', ['.jpeg'], ['image/jpeg', 'image/jpg'], 256 * MB, [
    'preview.media',
    'timeline.visual',
    'package.file',
  ]),
  createMediaFormat('gif', 'image', ['.gif'], ['image/gif'], 256 * MB, [
    'preview.media',
    'timeline.visual',
    'package.file',
  ]),
  createMediaFormat('webp', 'image', ['.webp'], ['image/webp'], 256 * MB, [
    'preview.media',
    'timeline.visual',
    'package.file',
  ]),
  createMediaFormat('bmp', 'image', ['.bmp'], ['image/bmp'], 256 * MB, [
    'preview.media',
    'timeline.visual',
    'package.file',
  ]),
  createMediaFormat('svg', 'image', ['.svg'], ['image/svg+xml'], 256 * MB, [
    'preview.media',
    'edit.text',
    'timeline.visual',
    'package.file',
  ]),
  createMediaFormat('tiff', 'image', ['.tiff'], ['image/tiff'], 256 * MB, [
    'preview.media',
    'timeline.visual',
    'package.file',
  ]),
]

export function getMediaFormatCategory(formatId: string): MediaFormatCategory | undefined {
  return MEDIA_FORMATS.find((format) => format.id === formatId)?.category
}

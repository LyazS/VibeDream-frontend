import type { AssetFormatDefinition } from '@/core/asset/types'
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
): MediaFormatDefinition {
  return {
    id: `media.${id}`,
    family: 'media',
    category,
    extensions,
    mimeTypes,
    maxBytes,
    sniff: (prefix) => sniffFileSignature(`media.${id}`, prefix),
    async validateImport(input) {
      if (input.file.size === 0) throw new Error('媒体文件为空')
      if (input.file.size > maxBytes) {
        throw new Error(`媒体文件超过大小限制: ${Math.floor(maxBytes / MB)} MB`)
      }
    },
  }
}

export const MEDIA_FORMATS: readonly MediaFormatDefinition[] = [
  createMediaFormat('mp4', 'video', ['.mp4'], ['video/mp4'], 1024 * MB),
  createMediaFormat('m4v', 'video', ['.m4v'], ['video/x-m4v'], 1024 * MB),
  createMediaFormat('mov', 'video', ['.mov'], ['video/mov', 'video/quicktime'], 1024 * MB),
  createMediaFormat('webm', 'video', ['.webm'], ['video/webm'], 1024 * MB),
  createMediaFormat('mkv', 'video', ['.mkv'], ['video/x-matroska'], 1024 * MB),
  createMediaFormat('avi', 'video', ['.avi'], ['video/avi'], 1024 * MB),
  createMediaFormat('wmv', 'video', ['.wmv'], ['video/wmv', 'video/x-ms-wmv'], 1024 * MB),
  createMediaFormat('flv', 'video', ['.flv'], ['video/flv', 'video/x-flv'], 1024 * MB),
  createMediaFormat('3gp', 'video', ['.3gp'], ['video/3gpp'], 1024 * MB),
  createMediaFormat('ogg', 'audio', ['.ogg'], ['audio/ogg', 'video/ogg'], 512 * MB),
  createMediaFormat('mp3', 'audio', ['.mp3'], ['audio/mpeg'], 512 * MB),
  createMediaFormat('wav', 'audio', ['.wav'], ['audio/wav'], 512 * MB),
  createMediaFormat('aac', 'audio', ['.aac'], ['audio/aac'], 512 * MB),
  createMediaFormat('flac', 'audio', ['.flac'], ['audio/flac'], 512 * MB),
  createMediaFormat('m4a', 'audio', ['.m4a'], ['audio/mp4'], 512 * MB),
  createMediaFormat('wma', 'audio', ['.wma'], ['audio/x-ms-wma'], 512 * MB),
  createMediaFormat('png', 'image', ['.png'], ['image/png'], 256 * MB),
  createMediaFormat('jpg', 'image', ['.jpg'], ['image/jpeg', 'image/jpg'], 256 * MB),
  createMediaFormat('jpeg', 'image', ['.jpeg'], ['image/jpeg', 'image/jpg'], 256 * MB),
  createMediaFormat('gif', 'image', ['.gif'], ['image/gif'], 256 * MB),
  createMediaFormat('webp', 'image', ['.webp'], ['image/webp'], 256 * MB),
  createMediaFormat('bmp', 'image', ['.bmp'], ['image/bmp'], 256 * MB),
  createMediaFormat('svg', 'image', ['.svg'], ['image/svg+xml'], 256 * MB),
  createMediaFormat('tiff', 'image', ['.tiff'], ['image/tiff'], 256 * MB),
]

export function getMediaFormatCategory(formatId: string): MediaFormatCategory | undefined {
  return MEDIA_FORMATS.find((format) => format.id === formatId)?.category
}
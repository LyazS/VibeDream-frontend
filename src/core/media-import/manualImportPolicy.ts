import { assetRegistry } from '@/core/asset/registryInstance'
import { splitLibraryName } from '@/core/directory/libraryName'

// 手动入口单独开放格式。注册给 Agent 或效果包的格式不会自动出现在文件选择器中。
const linkedFormats = new Set([
  'media.mp4',
  'media.m4v',
  'media.mov',
  'media.webm',
  'media.mkv',
  'media.avi',
  'media.wmv',
  'media.flv',
  'media.3gp',
  'media.ogg',
  'media.mp3',
  'media.wav',
  'media.aac',
  'media.flac',
  'media.m4a',
  'media.wma',
  'media.png',
  'media.jpg',
  'media.jpeg',
  'media.gif',
  'media.webp',
  'media.bmp',
  'media.svg',
  'media.tiff',
])
const copiedFormats = new Set(['font.ttf', 'font.otf', 'binary.cube'])

export function manualImportMode(name: string, rootKind: 'file' | 'directory') {
  const format = assetRegistry.getFormatByExtension(splitLibraryName(name).extension)
  if (!format) return
  if (format.family === 'media' && linkedFormats.has(format.id)) return 'link'
  if (rootKind === 'file' && copiedFormats.has(format.id)) return 'copy'
}

export function manualImportAccept() {
  const accept: Record<MIMEType, FileExtension[]> = {}
  for (const id of [...linkedFormats, ...copiedFormats]) {
    const format = assetRegistry.getFormat(id)?.format
    if (!format) continue
    const mime = (format.mimeTypes?.[0] ?? 'application/octet-stream') as MIMEType
    const extensions = (accept[mime] ??= [])
    extensions.push(...(format.extensions as readonly FileExtension[]))
  }
  return accept
}

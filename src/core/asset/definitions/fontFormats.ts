import type { AssetFormatDefinition } from '@/core/asset/types'
import { validateStandaloneSfnt } from '@/core/font-assets/sfnt'
import type { SfntMetadata } from '@/core/font-assets/types'

const FONT_MAX_BYTES = 32 * 1024 * 1024

function createFontFormat(
  id: 'font.ttf' | 'font.otf',
  ext: '.ttf' | '.otf',
  mimeTypes: string[],
): AssetFormatDefinition {
  const expected = id === 'font.ttf' ? 'ttf' : 'otf'
  const cache = new WeakMap<File, SfntMetadata>()
  return {
    id,
    family: 'font',
    capabilities: ['preview.font', 'package.file'],
    extensions: [ext],
    mimeTypes,
    maxBytes: FONT_MAX_BYTES,
    sniff(prefix) {
      if (prefix.length < 4) return false
      const view = new DataView(prefix.buffer, prefix.byteOffset, 4)
      const flavor = view.getUint32(0)
      return expected === 'ttf'
        ? flavor === 0x00010000 || flavor === 0x74727565
        : flavor === 0x4f54544f
    },
    async validateImport(input) {
      if (input.file.size > FONT_MAX_BYTES) {
        throw new Error('字体文件超过 32 MB 限制')
      }
      const bytes = await input.readBytes()
      input.signal?.throwIfAborted()
      cache.set(input.file, validateStandaloneSfnt(bytes, expected).metadata)
    },
    async readMetadata(input) {
      const metadata =
        cache.get(input.file) ?? validateStandaloneSfnt(await input.readBytes(), expected).metadata
      return { ...metadata }
    },
  }
}

export const FONT_FORMATS: readonly AssetFormatDefinition[] = [
  createFontFormat('font.ttf', '.ttf', ['font/ttf', 'application/x-font-ttf']),
  createFontFormat('font.otf', '.otf', ['font/otf', 'application/x-font-opentype']),
]

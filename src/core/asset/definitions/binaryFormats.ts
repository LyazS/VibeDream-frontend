import type { AssetFormatDefinition } from '@/core/asset/types'
import { CUBE_LUT_MAX_BYTES, parseCubeLut } from '@/core/lut-assets/cube'

const CUBE_LUT_FORMAT: AssetFormatDefinition = {
  id: 'binary.cube',
  family: 'binary',
  extensions: ['.cube'],
  mimeTypes: ['application/x-cube-lut', 'text/plain'],
  maxBytes: CUBE_LUT_MAX_BYTES,
  sniff(prefix) {
    const text = new TextDecoder().decode(prefix.subarray(0, 4096))
    return /(?:^|\n)\s*LUT_(?:3D|1D)_SIZE\s+\d+/i.test(text)
  },
  async validateImport(input) {
    if (input.file.size > CUBE_LUT_MAX_BYTES) {
      throw new Error('LUT 文件超过 32 MB 限制')
    }
    parseCubeLut(await input.readBytes())
    input.signal?.throwIfAborted()
  },
  async readMetadata(input) {
    return { ...parseCubeLut(await input.readBytes()) }
  },
}

export const BINARY_FORMATS: readonly AssetFormatDefinition[] = [CUBE_LUT_FORMAT]

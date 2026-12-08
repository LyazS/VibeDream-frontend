import type { AssetFormatDefinition } from '@/core/asset/types'
import {
  TEXT_FILE_DEFINITIONS,
  TEXT_FILE_EXTENSIONS,
  type TextFileExtension,
} from '@/core/text-assets/textFileDefinitions'

export interface TextFormatDefinition extends AssetFormatDefinition {
  family: 'text'
  textExtension: TextFileExtension
}

export const TEXT_FORMATS: readonly TextFormatDefinition[] = TEXT_FILE_EXTENSIONS.map((ext) => {
  const definition = TEXT_FILE_DEFINITIONS[ext]
  return {
    id: `text${ext}`,
    family: 'text',
    textExtension: ext,
    extensions: [ext],
    mimeTypes: [definition.mimeType],
    /** 文本正文单次写入上限；工具与保存路径共享同一限额。 */
    maxBytes: 1024 * 1024,
    async validateImport(input) {
      if (input.file.size === 0) return
      const bytes = await input.readBytes()
      input.signal?.throwIfAborted()
      if (bytes.includes(0)) throw new Error('文本文件包含二进制 NUL 字节')
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        throw new Error('文本文件不是有效的 UTF-8')
      }
    },
    async readMetadata() {
      return { encoding: 'utf-8', language: definition.language }
    },
  } satisfies TextFormatDefinition
})

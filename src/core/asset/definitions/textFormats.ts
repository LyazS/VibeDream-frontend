import { abortable } from '@/core/utils/abortable'
import type { AssetFormatDefinition, AssetFileInput } from '@/core/asset/types'
import {
  TEXT_FILE_DEFINITIONS,
  TEXT_FILE_EXTENSIONS,
  type TextFileExtension,
} from '@/core/text-assets/textFileDefinitions'

export interface TextFormatDefinition extends AssetFormatDefinition {
  family: 'text'
  textExtension: TextFileExtension
}

const textCapabilities = {
  '.txt': ['preview.text', 'edit.text', 'package.file'],
  '.md': ['preview.text', 'edit.text', 'package.file'],
  '.json': ['preview.text', 'edit.text', 'package.file'],
  '.js': ['preview.text', 'edit.text', 'package.file'],
  '.vert': ['preview.text', 'edit.text', 'package.file'],
  '.frag': ['preview.text', 'edit.text', 'package.file'],
  '.glsl': ['preview.text', 'edit.text', 'package.file'],
} satisfies Record<TextFileExtension, AssetFormatDefinition['capabilities']>

const decodedText = new WeakMap<Uint8Array, string>()
export async function decodeTextFile(input: AssetFileInput) {
  input.signal?.throwIfAborted()
  const bytes = await abortable(input.readBytes(), input.signal)
  input.signal?.throwIfAborted()
  const cached = decodedText.get(bytes)
  if (cached !== undefined) return cached
  if (bytes.includes(0)) throw new Error('文本文件包含二进制 NUL 字节')
  try {
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    decodedText.set(bytes, content)
    return content
  } catch {
    throw new Error('文本文件不是有效的 UTF-8')
  }
}

export const TEXT_FORMATS: readonly TextFormatDefinition[] = TEXT_FILE_EXTENSIONS.map((ext) => {
  const definition = TEXT_FILE_DEFINITIONS[ext]
  return {
    id: `text${ext}`,
    family: 'text',
    capabilities: textCapabilities[ext],
    textExtension: ext,
    extensions: [ext],
    mimeTypes: [definition.mimeType],
    /** 文本正文单次写入上限；工具与保存路径共享同一限额。 */
    maxBytes: 1024 * 1024,
    async validateImport(input) {
      await decodeTextFile(input)
    },
    async readMetadata() {
      return { encoding: 'utf-8', language: definition.language }
    },
  } satisfies TextFormatDefinition
})

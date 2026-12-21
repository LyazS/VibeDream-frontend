import { normalizeLibraryName } from '@/core/directory/libraryName'

export type TextFileExtension =
  | '.json'
  | '.md'
  | '.txt'
  | '.js'
  | '.glsl'
  | '.vert'
  | '.frag'
  | '.svg'

export type TextLanguage = 'json' | 'markdown' | 'plaintext' | 'javascript' | 'glsl'

export const TEXT_FILE_EXTENSIONS: readonly TextFileExtension[] = [
  '.json',
  '.md',
  '.txt',
  '.js',
  '.glsl',
  '.vert',
  '.frag',
  '.svg',
]

export const TEXT_FILE_DEFINITIONS = {
  '.json': {
    label: 'JSON',
    language: 'json',
    defaultContent: '{}\n',
    typeLabelKey: 'media.textFile.typeJson',
    mimeType: 'application/json',
  },
  '.md': {
    label: 'Markdown',
    language: 'markdown',
    defaultContent: '',
    typeLabelKey: 'media.textFile.typeMarkdown',
    mimeType: 'text/markdown',
  },
  '.txt': {
    label: '文本',
    language: 'plaintext',
    defaultContent: '',
    typeLabelKey: 'media.textFile.typeText',
    mimeType: 'text/plain',
  },
  '.js': {
    label: 'JavaScript',
    language: 'javascript',
    defaultContent: '',
    typeLabelKey: 'media.textFile.typeJavaScript',
    mimeType: 'text/javascript',
  },
  '.glsl': {
    label: 'GLSL',
    language: 'glsl',
    defaultContent: '',
    typeLabelKey: 'media.textFile.typeGlsl',
    mimeType: 'text/plain',
  },
  '.vert': {
    label: 'Vertex Shader',
    language: 'glsl',
    defaultContent: '',
    typeLabelKey: 'media.textFile.typeVertexShader',
    mimeType: 'text/plain',
  },
  '.frag': {
    label: 'Fragment Shader',
    language: 'glsl',
    defaultContent: '',
    typeLabelKey: 'media.textFile.typeFragmentShader',
    mimeType: 'text/plain',
  },
  '.svg': {
    label: 'SVG',
    language: 'plaintext',
    defaultContent: '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">\n</svg>\n',
    typeLabelKey: 'media.textFile.typeSvg',
    mimeType: 'text/plain',
  },
} as const satisfies Record<
  TextFileExtension,
  {
    label: string
    language: TextLanguage
    defaultContent: string
    typeLabelKey: string
    mimeType: string
  }
>

export function isTextFileExtension(value: unknown): value is TextFileExtension {
  return typeof value === 'string' && TEXT_FILE_EXTENSIONS.includes(value as TextFileExtension)
}

export function getTextFileDefinition(ext: TextFileExtension) {
  return TEXT_FILE_DEFINITIONS[ext]
}

export function getTextFileTypeLabelKey(ext: TextFileExtension): string {
  return TEXT_FILE_DEFINITIONS[ext].typeLabelKey
}

export type TextFileNameErrorCode = 'invalid_name' | 'extension_mismatch' | 'missing_extension'

export type TextFileNameResolution =
  | { ok: true; name: string; stem: string; ext: TextFileExtension }
  | { ok: false; code: TextFileNameErrorCode; error: string }

type TextFileNameInputResult =
  | { ok: true; name: string }
  | { ok: false; code: 'invalid_name'; error: string }

function validateTextFileNameInput(input: string): TextFileNameInputResult {
  const normalizedName = normalizeLibraryName(input)
  if (!normalizedName) {
    return { ok: false, code: 'invalid_name', error: '文件名不能为空' }
  }
  if (normalizedName === '.' || normalizedName === '..') {
    return { ok: false, code: 'invalid_name', error: '文件名不能为 . 或 ..' }
  }
  if (/[/\\]/.test(normalizedName) || /[\u0000-\u001f\u007f]/.test(normalizedName)) {
    return { ok: false, code: 'invalid_name', error: '文件名不能包含路径分隔符或控制字符' }
  }
  return { ok: true, name: normalizedName }
}

/**
 * 仅用于新建文本文件：用户已显式选择格式，因此输入可以只包含文件主体。
 * 返回的 name 始终包含选中的扩展名，存储路径仍使用资产 ID。
 */
export function resolveCreateTextFileName(
  input: string,
  selectedExt: TextFileExtension,
): TextFileNameResolution {
  const inputResult = validateTextFileNameInput(input)
  if (!inputResult.ok) return inputResult

  const normalizedName = inputResult.name
  const lowerName = normalizedName.toLowerCase()
  const matchedExt = TEXT_FILE_EXTENSIONS.find((ext) => lowerName.endsWith(ext))
  if (matchedExt) {
    if (matchedExt !== selectedExt) {
      return {
        ok: false,
        code: 'extension_mismatch',
        error: '文件名扩展名与所选格式不匹配',
      }
    }

    const stem = normalizedName.slice(0, -matchedExt.length).trim()
    if (!stem) {
      return { ok: false, code: 'invalid_name', error: '文件名不能为空' }
    }
    return { ok: true, name: `${stem}${selectedExt}`, stem, ext: selectedExt }
  }

  return {
    ok: true,
    name: `${normalizedName}${selectedExt}`,
    stem: normalizedName,
    ext: selectedExt,
  }
}

/**
 * 校验已有文本资产的完整名称。重命名等操作不得自动补全后缀，只接受
 * 已包含当前扩展名的名称；扩展名比较不区分大小写。
 */
export function validateTextAssetFileName(
  input: string,
  ext: TextFileExtension,
): TextFileNameResolution {
  const inputResult = validateTextFileNameInput(input)
  if (!inputResult.ok) return inputResult

  const normalizedName = inputResult.name
  const lowerName = normalizedName.toLowerCase()
  if (!lowerName.endsWith(ext)) {
    const matchedExt = TEXT_FILE_EXTENSIONS.find((candidate) => lowerName.endsWith(candidate))
    return {
      ok: false,
      code: matchedExt ? 'extension_mismatch' : 'missing_extension',
      error: matchedExt ? '文件名扩展名与当前格式不匹配' : `文件名必须保留当前扩展名 ${ext}`,
    }
  }

  const stem = normalizedName.slice(0, -ext.length).trim()
  if (!stem) {
    return { ok: false, code: 'invalid_name', error: '文件名不能为空' }
  }
  return { ok: true, name: normalizedName, stem, ext }
}

export function getTextByteLength(content: string): number {
  return new TextEncoder().encode(content).length
}

export function formatTextByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) {
    const kilobytes = bytes / 1024
    return `${kilobytes >= 10 ? kilobytes.toFixed(0) : kilobytes.toFixed(1)} KB`
  }
  const megabytes = bytes / (1024 * 1024)
  return `${megabytes >= 10 ? megabytes.toFixed(0) : megabytes.toFixed(1)} MB`
}

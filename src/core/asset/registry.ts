import type {
  AssetCapability,
  AssetContentContext,
  AssetFamily,
  AssetFamilyDefinition,
  AssetFamilyId,
  AssetFileInput,
  AssetFormatDefinition,
  AssetFormatId,
  AssetPackageFileContent,
  AssetResolveResult,
  ResolvedAssetType,
} from './types'
export type AssetCapabilityErrorCode =
  | 'format_not_registered'
  | 'family_mismatch'
  | 'capability_unsupported'

export class AssetCapabilityError extends Error {
  constructor(
    public readonly code: AssetCapabilityErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'AssetCapabilityError'
  }
}

export type AssetImportErrorCode =
  | 'unsupported_format'
  | 'ambiguous_format'
  | 'signature_mismatch'
  | 'import_validation_failed'
  | 'content_too_large'

export class AssetImportError extends Error {
  constructor(
    public readonly code: AssetImportErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'AssetImportError'
  }
}

import { splitLibraryName, isValidLibraryDirectoryName } from '@/core/directory/libraryName'
import { AssetFileError } from './files/errors'

const PREFIX_LENGTH = 4096

export function normalizeAssetExtension(extension: string): string {
  const value = extension.trim().toLowerCase()
  if (!value) return ''
  return value.startsWith('.') ? value : `.${value}`
}

export function createAssetFileInput(file: File, familyHint?: AssetFamily): AssetFileInput {
  let prefixCache: Uint8Array | null = null
  let prefixRequest: Promise<Uint8Array> | null = null
  let prefixRequestLength = 0
  let bytesCache: Promise<Uint8Array> | null = null

  const readPrefix = async (length: number): Promise<Uint8Array> => {
    const requested = Math.max(0, Math.min(Math.floor(length), PREFIX_LENGTH * 4))
    if (prefixCache && prefixCache.length >= requested) return prefixCache.subarray(0, requested)
    if (!prefixRequest || prefixRequestLength < requested) {
      const targetLength = Math.max(requested, PREFIX_LENGTH)
      prefixRequestLength = targetLength
      prefixRequest = file
        .slice(0, targetLength)
        .arrayBuffer()
        .then((buffer) => new Uint8Array(buffer))
    }
    const prefix = await prefixRequest
    if (!prefixCache || prefix.length > prefixCache.length) prefixCache = prefix
    return prefix.subarray(0, Math.min(requested, prefix.length))
  }

  const readBytes = (): Promise<Uint8Array> => {
    if (!bytesCache) {
      bytesCache = file.arrayBuffer().then((buffer) => new Uint8Array(buffer))
    }
    return bytesCache
  }

  return { file, familyHint, readPrefix, readBytes }
}

function isMimeMatch(format: AssetFormatDefinition, mimeType: string): boolean {
  if (!mimeType) return false
  return (format.mimeTypes ?? []).some((value) => value.toLowerCase() === mimeType)
}

function extensionOf(file: File): string {
  return isValidLibraryDirectoryName(file.name)
    ? splitLibraryName(file.name).extension.toLowerCase()
    : ''
}

function asciiAt(prefix: Uint8Array, offset: number, text: string): boolean {
  if (prefix.length < offset + text.length) return false
  for (let index = 0; index < text.length; index += 1) {
    if (prefix[offset + index] !== text.charCodeAt(index)) return false
  }
  return true
}

export function sniffFileSignature(formatId: AssetFormatId, prefix: Uint8Array): boolean {
  const starts = (signature: readonly number[], offset = 0) =>
    signature.every((byte, index) => prefix[offset + index] === byte)

  switch (formatId) {
    case 'media.png':
      return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    case 'media.jpg':
    case 'media.jpeg':
      return starts([0xff, 0xd8, 0xff])
    case 'media.gif':
      return asciiAt(prefix, 0, 'GIF87a') || asciiAt(prefix, 0, 'GIF89a')
    case 'media.webp':
      return asciiAt(prefix, 0, 'RIFF') && asciiAt(prefix, 8, 'WEBP')
    case 'media.bmp':
      return asciiAt(prefix, 0, 'BM')
    case 'media.tiff':
      return starts([0x49, 0x49, 0x2a, 0x00]) || starts([0x4d, 0x4d, 0x00, 0x2a])
    case 'media.svg': {
      // 导出器常把 BOM、xml 声明、注释或 DOCTYPE 摆在 <svg> 前面；
      // 只认「xml 声明后紧跟 <svg>」会把 Figma/Illustrator 的产物判成不支持。
      let rest = new TextDecoder()
        .decode(prefix.subarray(0, 512))
        .replace(/^\uFEFF/, '')
        .trimStart()
      for (let guard = 0; guard < 8; guard += 1) {
        const next = rest
          .replace(/^<\?xml[^>]*>/, '')
          .replace(/^<!--[\s\S]*?-->/, '')
          .replace(/^<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>/, '')
          .trimStart()
        if (next === rest) break
        rest = next
      }
      return /^<svg[\s/>]/i.test(rest)
    }
    case 'media.mp4':
    case 'media.m4v':
    case 'media.m4a':
    case 'media.mov':
    case 'media.3gp':
      return asciiAt(prefix, 4, 'ftyp')
    case 'media.webm':
    case 'media.mkv':
      return starts([0x1a, 0x45, 0xdf, 0xa3])
    case 'media.ogg':
      return asciiAt(prefix, 0, 'OggS')
    case 'media.wav':
      return asciiAt(prefix, 0, 'RIFF') && asciiAt(prefix, 8, 'WAVE')
    case 'media.avi':
      return asciiAt(prefix, 0, 'RIFF') && asciiAt(prefix, 8, 'AVI ')
    case 'media.mp3':
      return asciiAt(prefix, 0, 'ID3') || (prefix[0] === 0xff && (prefix[1] & 0xe0) === 0xe0)
    case 'media.flac':
      return asciiAt(prefix, 0, 'fLaC')
    case 'media.aac':
      return prefix[0] === 0xff && (prefix[1] & 0xf6) === 0xf0
    case 'media.wmv':
    case 'media.wma':
      return starts([0x30, 0x26, 0xb2, 0x75])
    case 'media.flv':
      return asciiAt(prefix, 0, 'FLV')
    case 'font.ttf':
      return starts([0x00, 0x01, 0x00, 0x00]) || asciiAt(prefix, 0, 'true')
    case 'font.otf':
      return asciiAt(prefix, 0, 'OTTO')
    default:
      return false
  }
}

export class AssetRegistry {
  private readonly families = new Map<AssetFamilyId, AssetFamilyDefinition>()
  private readonly formats = new Map<AssetFormatId, ResolvedAssetType>()
  private readonly extensionIndex = new Map<string, AssetFormatId[]>()

  registerFamily(definition: AssetFamilyDefinition): void {
    if (this.families.has(definition.family)) {
      throw new Error(`资产 Family 已注册: ${definition.family}`)
    }
    if (definition.storage !== 'text' && definition.storage !== 'binary') {
      throw new Error(`资产 Family 存储类型无效: ${definition.family}`)
    }

    // 先完成全部格式校验再写入索引，避免一次失败的注册留下半注册 Family。
    this.families.set(definition.family, definition)
    try {
      const pendingIds = new Set<AssetFormatId>()
      for (const format of definition.formats) {
        this.assertFormatCanRegister(definition.family, format, pendingIds)
        pendingIds.add(format.id)
      }
    } catch (error) {
      this.families.delete(definition.family)
      throw error
    }

    for (const format of definition.formats) this.registerFormat(definition.family, format)
  }

  registerFormat(family: AssetFamily, format: AssetFormatDefinition): void {
    this.assertFormatCanRegister(family, format)

    const familyDefinition = this.families.get(family)!
    const resolved: ResolvedAssetType = { family: familyDefinition, format }
    this.formats.set(format.id, resolved)

    const extensions = format.extensions.map(normalizeAssetExtension)
    for (const extension of extensions) {
      const candidates = this.extensionIndex.get(extension) ?? []
      candidates.push(format.id)
      this.extensionIndex.set(extension, candidates)
    }
  }

  private assertFormatCanRegister(
    family: AssetFamily,
    format: AssetFormatDefinition,
    pendingIds: Set<AssetFormatId> = new Set(),
  ): void {
    if (!this.families.has(family)) {
      throw new Error(`资产 Family 未注册: ${family}`)
    }
    if (format.family !== family) {
      throw new Error(`资产格式 Family 不匹配: ${format.id}`)
    }
    if (this.formats.has(format.id) || pendingIds.has(format.id)) {
      throw new Error(`资产格式已注册: ${format.id}`)
    }
    if (format.extensions.length === 0) {
      throw new Error(`资产格式缺少扩展名: ${format.id}`)
    }

    const extensions = format.extensions.map(normalizeAssetExtension)
    if (extensions.some((ext) => !/^\.[^./\\\s]+$/.test(ext) || ext === '.meta')) {
      throw new Error('资产扩展名无效或已保留')
    }
    if (new Set(extensions).size !== extensions.length) {
      throw new Error(`资产格式包含重复扩展名: ${format.id}`)
    }
  }

  getFamily(family: AssetFamilyId): AssetFamilyDefinition | undefined {
    return this.families.get(family)
  }

  getFormat(formatId: AssetFormatId): ResolvedAssetType | undefined {
    return this.formats.get(formatId)
  }

  getFormatByExtension(extension: string, family?: AssetFamily): AssetFormatDefinition | undefined {
    const normalized = normalizeAssetExtension(extension)
    const candidates = this.extensionIndex.get(normalized) ?? []
    const matches = candidates
      .map((id) => this.formats.get(id))
      .filter((value): value is ResolvedAssetType => Boolean(value))
      .filter((value) => !family || value.family.family === family)
    return matches.length === 1 ? matches[0]!.format : undefined
  }

  resolveByAsset(asset: {
    format: AssetFormatId
    family: AssetFamilyId
  }): ResolvedAssetType | undefined {
    const resolved = this.formats.get(asset.format)
    if (
      !resolved ||
      resolved.family.family !== asset.family ||
      resolved.format.family !== asset.family
    ) {
      return undefined
    }
    return resolved
  }

  supports(
    asset: { format: AssetFormatId; family: AssetFamilyId },
    capability: AssetCapability,
  ): boolean {
    const resolved = this.resolveByAsset(asset)
    if (!resolved || 'invalid' in asset || 'unsupported' in asset) return false
    const adapter = this.getCapabilityAdapter(resolved, capability)
    return adapter?.supports(asset as never) ?? false
  }

  getCapabilityAdapter(
    resolved: ResolvedAssetType,
    capability: AssetCapability,
  ): ReturnType<typeof getCapabilityAdapter> {
    const registered = this.formats.get(resolved.format.id)
    if (
      registered?.family !== resolved.family ||
      registered.format !== resolved.format ||
      resolved.format.family !== resolved.family.family ||
      !resolved.format.capabilities?.includes(capability)
    )
      return undefined
    return getCapabilityAdapter(resolved.family.adapters, capability)
  }

  capabilitiesFor(asset: { format: string; family: string }): AssetCapability[] {
    return (
      this.resolveByAsset(asset)?.format.capabilities?.filter((c) => this.supports(asset, c)) ?? []
    )
  }

  getImportAccept(options?: { family?: AssetFamily }): string[] {
    const accepted = new Set<string>()
    for (const resolved of this.formats.values()) {
      if (options?.family && resolved.family.family !== options.family) continue
      for (const extension of resolved.format.extensions) {
        const normalized = normalizeAssetExtension(extension)
        if (normalized) accepted.add(normalized)
      }
      for (const mimeType of resolved.format.mimeTypes ?? []) accepted.add(mimeType)
    }
    return [...accepted]
  }

  async resolveByFile(input: AssetFileInput): Promise<AssetResolveResult> {
    input.signal?.throwIfAborted()
    const extension = extensionOf(input.file)
    const mimeType = input.file.type.trim().toLowerCase()

    let candidates = (this.extensionIndex.get(extension) ?? [])
      .map((id) => this.formats.get(id)!)
      .filter((c) => !input.familyHint || c.family.family === input.familyHint)
    if (!candidates.length) return { status: 'unsupported', reason: 'no_matching_format' }
    if (!input.familyHint && candidates.length > 1) {
      const narrowed = candidates.filter((c) => isMimeMatch(c.format, mimeType))
      if (narrowed.length) candidates = narrowed
    }
    if (candidates.length > 1) return { status: 'ambiguous', candidates }
    const value = candidates[0]!
    if (value.format.maxBytes !== undefined && input.file.size > value.format.maxBytes)
      return { status: 'unsupported', reason: 'content_too_large' }
    if (
      value.family.family === 'media' &&
      mimeType &&
      !isMimeMatch(value.format, mimeType) &&
      [...this.formats.values()].some(
        (item) => item.family.family === 'media' && isMimeMatch(item.format, mimeType),
      )
    )
      return { status: 'unsupported', reason: 'signature_mismatch' }
    if (value.format.sniff && value.format.family !== 'binary') {
      const prefix = await input.readPrefix(PREFIX_LENGTH)
      input.signal?.throwIfAborted()
      if (!value.format.sniff(prefix))
        return { status: 'unsupported', reason: 'signature_mismatch' }
    }
    return { status: 'resolved', value }
  }

  async resolveAndValidateFile(input: AssetFileInput): Promise<ResolvedAssetType> {
    const result = await this.resolveByFile(input)
    if (result.status === 'ambiguous') {
      throw new AssetImportError(
        'ambiguous_format',
        `无法确定资产格式: ${result.candidates.map((candidate) => candidate.format.id).join(', ')}`,
      )
    }
    if (result.status === 'unsupported') {
      if (result.reason === 'content_too_large')
        throw new AssetImportError('content_too_large', '文件超过格式大小限制')
      const code =
        result.reason === 'signature_mismatch' ? 'signature_mismatch' : 'unsupported_format'
      throw new AssetImportError(
        code,
        `文件格式不支持或与扩展名不符，请检查扩展名: ${input.file.name}`,
      )
    }
    try {
      await result.value.format.validateImport?.(input)
    } catch (error) {
      input.signal?.throwIfAborted()
      if (
        error instanceof AssetImportError ||
        error instanceof AssetFileError ||
        error instanceof DOMException
      )
        throw error
      throw new AssetImportError(
        'import_validation_failed',
        error instanceof Error ? error.message : '文件校验失败',
      )
    }
    input.signal?.throwIfAborted()
    return result.value
  }

  async readForCapability(
    asset: { format: AssetFormatId; family: AssetFamilyId },
    capability: AssetCapability,
    context: AssetContentContext,
  ): Promise<AssetPackageFileContent> {
    const resolved = this.formats.get(asset.format)
    if (!resolved) {
      throw new AssetCapabilityError('format_not_registered', `资产格式未注册: ${asset.format}`)
    }
    if (resolved.family.family !== asset.family || resolved.format.family !== asset.family) {
      throw new AssetCapabilityError('family_mismatch', `资产 Family 与格式不匹配: ${asset.family}`)
    }
    if (capability !== 'package.file') {
      throw new AssetCapabilityError('capability_unsupported', `能力不支持内容读取: ${capability}`)
    }

    const adapter = this.getCapabilityAdapter(resolved, capability)
    if (!adapter || !this.supports(asset, capability)) {
      throw new AssetCapabilityError('capability_unsupported', '资产不支持效果包文件')
    }
    const packageAdapter = resolved.family.adapters.packageFile
    if (!packageAdapter) {
      throw new AssetCapabilityError('capability_unsupported', '资产不支持效果包文件')
    }
    return packageAdapter.read(asset as never, context)
  }
}

function getCapabilityAdapter(
  adapters: AssetFamilyDefinition['adapters'],
  capability: AssetCapability,
) {
  if (
    capability === 'preview.text' ||
    capability === 'preview.font' ||
    capability === 'preview.media'
  ) {
    const preview = adapters.preview
    if (!preview) return undefined
    const kind = capability.slice('preview.'.length)
    return preview.kind === kind ? preview : undefined
  }
  if (capability === 'edit.text') return adapters.textEditor
  if (capability === 'timeline.visual') return adapters.timeline?.visual
  if (capability === 'timeline.audio') return adapters.timeline?.audio
  return adapters.packageFile
}

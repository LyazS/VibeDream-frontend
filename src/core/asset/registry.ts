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

export class AssetImportError extends Error {
  constructor(
    public readonly code: AssetImportErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'AssetImportError'
  }
}

import { extractExtension } from '@/core/utils/mediaPathUtils'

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
  return extractExtension(file.name)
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
      return /^<svg[\s>]/i.test(rest)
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

function hasSniff(format: AssetFormatDefinition): boolean {
  return typeof format.sniff === 'function'
}

export class AssetRegistry {
  private readonly families = new Map<AssetFamilyId, AssetFamilyDefinition>()
  private readonly formats = new Map<AssetFormatId, ResolvedAssetType>()
  private readonly extensionIndex = new Map<string, AssetFormatId[]>()
  private readonly mimeIndex = new Map<string, AssetFormatId[]>()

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
    for (const mimeType of format.mimeTypes ?? []) {
      const normalizedMime = mimeType.trim().toLowerCase()
      if (!normalizedMime) continue
      const candidates = this.mimeIndex.get(normalizedMime) ?? []
      candidates.push(format.id)
      this.mimeIndex.set(normalizedMime, candidates)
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
    if (!resolved) return false
    const adapter = getCapabilityAdapter(resolved.family.adapters, capability)
    return adapter?.supports(asset as never) ?? false
  }

  getCapabilityAdapter(
    resolved: ResolvedAssetType,
    capability: AssetCapability,
  ): ReturnType<typeof getCapabilityAdapter> {
    return getCapabilityAdapter(resolved.family.adapters, capability)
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

    const extensionCandidates = this.extensionIndex.get(extension) ?? []
    const mimeCandidates = mimeType ? (this.mimeIndex.get(mimeType) ?? []) : []
    const candidateIds = new Set<AssetFormatId>()

    const addCandidate = (formatId: AssetFormatId): void => {
      const resolved = this.formats.get(formatId)
      if (!resolved) return
      if (input.familyHint && resolved.family.family !== input.familyHint) return
      candidateIds.add(formatId)
    }

    if (extensionCandidates.length > 0) {
      for (const formatId of extensionCandidates) addCandidate(formatId)
    }
    if (candidateIds.size === 0 && mimeCandidates.length > 0) {
      for (const formatId of mimeCandidates) addCandidate(formatId)
    }

    if (candidateIds.size > 0) {
      const candidates = [...candidateIds]
        .map((id) => this.formats.get(id))
        .filter((value): value is ResolvedAssetType => Boolean(value))
      const withMimeFirst = [...candidates].sort((left, right) => {
        const leftMime = isMimeMatch(left.format, mimeType) ? 0 : 1
        const rightMime = isMimeMatch(right.format, mimeType) ? 0 : 1
        return leftMime - rightMime
      })

      const needsSignature = candidates.some((candidate) => hasSniff(candidate.format))
      const prefix = needsSignature ? await input.readPrefix(PREFIX_LENGTH) : undefined
      input.signal?.throwIfAborted()

      // 先在候选集内按文件头判定：`.svg` 这类同扩展名跨 family 的情况靠它区分。
      const sniffed = prefix
        ? withMimeFirst.filter(
            (candidate) => hasSniff(candidate.format) && candidate.format.sniff!(prefix),
          )
        : []
      if (sniffed.length === 1) return { status: 'resolved', value: sniffed[0]! }
      if (sniffed.length > 1) {
        const narrowed = sniffed.filter((candidate) => isMimeMatch(candidate.format, mimeType))
        if (narrowed.length === 1) return { status: 'resolved', value: narrowed[0]! }
        return { status: 'ambiguous', candidates: sniffed }
      }

      // 扩展名与文件头不一致（改名、导出器写错 MIME）时以真实文件头为准，
      // 否则「.jpg 里装的 PNG」会被直接判成不支持。
      if (prefix) {
        const bySignature = [...this.formats.values()].filter(
          (candidate) =>
            (!input.familyHint || candidate.family.family === input.familyHint) &&
            hasSniff(candidate.format) &&
            candidate.format.sniff!(prefix),
        )
        if (bySignature.length === 1) return { status: 'resolved', value: bySignature[0]! }
        if (bySignature.length > 1) {
          const byExtension = bySignature.filter((candidate) =>
            candidate.format.extensions.some(
              (value) => normalizeAssetExtension(value) === extension,
            ),
          )
          if (byExtension.length === 1) return { status: 'resolved', value: byExtension[0]! }
          const byMime = bySignature.filter((candidate) => isMimeMatch(candidate.format, mimeType))
          if (byMime.length === 1) return { status: 'resolved', value: byMime[0]! }
          // 同一份文件头常对应多个等价扩展名（.jpg/.jpeg），按注册顺序取第一个。
          return { status: 'resolved', value: bySignature[0]! }
        }
      }

      // 文件头无法识别时退回扩展名/MIME 的唯一命中，交给各格式的 validateImport 兜底，
      // 避免把无法嗅探的容器变体（或旧版本能导入的文件）一刀切成「不支持」。
      const mimeMatched = withMimeFirst.filter((candidate) =>
        isMimeMatch(candidate.format, mimeType),
      )
      if (mimeMatched.length === 1) return { status: 'resolved', value: mimeMatched[0]! }
      if (mimeMatched.length > 1) return { status: 'ambiguous', candidates: mimeMatched }
      const matched = withMimeFirst.filter((candidate) => !hasSniff(candidate.format))
      if (matched.length === 1) return { status: 'resolved', value: matched[0]! }
      if (matched.length > 1) return { status: 'ambiguous', candidates: matched }
      if (withMimeFirst.length === 1) return { status: 'resolved', value: withMimeFirst[0]! }
      return { status: 'unsupported', reason: 'signature_mismatch' }
    }

    const sniffCandidates = [...this.formats.values()].filter(
      (candidate) =>
        (!input.familyHint || candidate.family.family === input.familyHint) &&
        hasSniff(candidate.format),
    )
    if (sniffCandidates.length === 0) {
      return { status: 'unsupported', reason: 'no_matching_format' }
    }

    const prefix = await input.readPrefix(PREFIX_LENGTH)
    input.signal?.throwIfAborted()
    const matched = sniffCandidates.filter((candidate) => candidate.format.sniff!(prefix))
    if (matched.length === 1) return { status: 'resolved', value: matched[0]! }
    if (matched.length > 1) {
      const mimeMatched = matched.filter((candidate) => isMimeMatch(candidate.format, mimeType))
      if (mimeMatched.length === 1) return { status: 'resolved', value: mimeMatched[0]! }
      return { status: 'ambiguous', candidates: matched }
    }
    return { status: 'unsupported', reason: 'no_matching_format' }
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
      const code =
        result.reason === 'signature_mismatch' ? 'signature_mismatch' : 'unsupported_format'
      throw new AssetImportError(code, `不支持的文件格式: ${input.file.name}`)
    }
    try {
      await result.value.format.validateImport?.(input)
    } catch (error) {
      if (error instanceof AssetImportError) throw error
      throw new AssetImportError(
        'import_validation_failed',
        error instanceof Error ? error.message : '文件校验失败',
      )
    }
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

    const adapter = getCapabilityAdapter(resolved.family.adapters, capability)
    if (!adapter || !adapter.supports(asset as never)) {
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

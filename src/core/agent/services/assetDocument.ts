/**
 * Asset Doc v1 生成器。
 *
 * 把资产库文件的元数据渲染成可 grep、行号稳定的 Markdown 文档；
 * 不读媒体字节、不写入资产 ID/签名 URL/绝对磁盘路径，也不缓存结果。
 */

import type {
  InvalidLibraryAsset,
  UnifiedLibraryAssetData,
  UnsupportedLibraryAsset,
} from '@/core/asset/types'
import {
  isBinaryAsset,
  isFontAsset,
  isInvalidAsset,
  isMediaAsset,
  isUnsupportedAsset,
} from '@/core/asset/types'
import type { MediaLibraryAssetData } from '@/core/asset/types'
import type { MusicAnalysisMetadata } from '@/core/mediaitem/types'
import { MediaItemQueries } from '@/core/mediaitem/queries'
import { framesToTimecode } from '@/core/utils/timeUtils'
import { FRAME_RATE } from '@/constants/TimeConstants'
import type { FontAssetMetadata, SfntMetadata } from '@/core/font-assets/types'
import type { FontLibraryAssetData } from '@/core/font-assets/factory'
import type { BinaryLibraryAssetData } from '@/core/binary-assets/types'
import { getAssetPath } from '../tools/libraryFileView'

export const ASSET_DOC_VERSION = 1

export type AssetDocKind = 'media' | 'font' | 'binary' | 'unsupported' | 'invalid'

export interface GeneratedAssetDocument {
  docKind: AssetDocKind
  /** `docVersion: 1` 的 Markdown 正文，行号从 1 开始。 */
  document: string
  sourceUpdatedAt: string
}

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'string') return formatStringScalar(value)
  return formatJsonLike(value)
}

function formatStringScalar(value: string): string {
  const needsQuotes =
    value === '' ||
    /^[\s]|[\s]$/.test(value) ||
    /[#\[\]{},&*?|<>=!%@`"']/.test(value) ||
    /^(?:null|true|false|~)$/i.test(value)
  return needsQuotes ? JSON.stringify(value) : value
}

function formatJsonLike(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) return `[${value.map(formatJsonLike).join(', ')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const entries = Object.keys(record)
      .sort()
      .map((key) => `${key}: ${formatJsonLike(record[key])}`)
    return `{${entries.join(', ')}}`
  }
  return 'null'
}

function frontMatter(lines: Array<[string, unknown]>): string {
  return ['---', ...lines.map(([key, value]) => `${key}: ${formatScalar(value)}`), '---'].join('\n')
}

function mediaDuration(asset: MediaLibraryAssetData): {
  timecode: string | null
  seconds: string | null
} {
  if (
    typeof asset.duration !== 'number' ||
    !Number.isFinite(asset.duration) ||
    asset.duration <= 0
  ) {
    return { timecode: null, seconds: null }
  }
  return {
    timecode: framesToTimecode(asset.duration),
    seconds: (asset.duration / FRAME_RATE).toFixed(1),
  }
}

function formatMusicAnalysis(analysis: MusicAnalysisMetadata): string {
  const lines = [
    '## 音乐分析',
    '',
    `- BPM：${analysis.bpm === null ? 'null' : analysis.bpm}`,
    `- 拍号：${analysis.meter}/4`,
    `- 节拍数：${analysis.beats.length}`,
  ]
  if (analysis.segments.length > 0) {
    lines.push('- 分段：')
    for (const segment of analysis.segments) {
      lines.push(`  - ${segment.start.toFixed(2)}s – ${segment.end.toFixed(2)}s：${segment.label}`)
    }
  }
  return lines.join('\n')
}

function generateMediaDocument(asset: MediaLibraryAssetData): string {
  const size = asset.metadata?.info ?? MediaItemQueries.getOriginalSize(asset)
  const duration = mediaDuration(asset)
  const header = frontMatter([
    ['docVersion', ASSET_DOC_VERSION],
    ['docKind', 'media'],
    ['kind', 'lightcut-asset'],
    ['name', asset.name],
    ['path', getAssetPath(asset)],
    ['family', 'media'],
    ['mediaType', asset.mediaType],
    ['mediaStatus', asset.mediaStatus],
    ['mimeType', asset.content.mimeType ?? null],
    ['byteLength', asset.content.byteLength],
    ['width', size?.width ?? null],
    ['height', size?.height ?? null],
    ['duration', duration.timecode],
    ['durationSeconds', duration.seconds],
    ['createdAt', asset.createdAt],
    ['updatedAt', asset.updatedAt],
    ['sourceType', asset.source?.type ?? null],
  ])
  const sections = [header, '', `# ${asset.name}`]
  const musicAnalysis = asset.metadata?.musicAnalysis
  if (musicAnalysis) sections.push('', formatMusicAnalysis(musicAnalysis))
  return `${sections.join('\n')}\n`
}

function generateFontDocument(asset: FontLibraryAssetData): string {
  const metadata = (asset.metadata ?? {}) as FontAssetMetadata & Partial<SfntMetadata>
  const header = frontMatter([
    ['docVersion', ASSET_DOC_VERSION],
    ['docKind', 'font'],
    ['kind', 'lightcut-asset'],
    ['name', asset.name],
    ['path', getAssetPath(asset)],
    ['family', 'font'],
    ['format', asset.format],
    ['mimeType', asset.content.mimeType ?? null],
    ['byteLength', asset.content.byteLength],
    ['createdAt', asset.createdAt],
    ['updatedAt', asset.updatedAt],
    ['fontFamily', metadata.fontFamily ?? null],
    ['subfamily', metadata.subfamily ?? null],
    ['weight', metadata.weight ?? null],
    ['style', metadata.style ?? null],
    ['unitsPerEm', metadata.unitsPerEm ?? null],
    ['glyphCount', metadata.glyphCount ?? null],
  ])
  return [
    header,
    '',
    `# ${asset.name}`,
    '',
    '## 字体信息',
    '',
    `- 字体族：${metadata.fontFamily ?? '未提供'}`,
    `- 子族：${metadata.subfamily ?? '未提供'}`,
    `- 字重：${metadata.weight ?? '未提供'}`,
    `- 字形数：${metadata.glyphCount ?? '未提供'}`,
    '',
    '## 用途',
    '',
    '字体资产，供文本片段与字幕选择；正文是二进制，不在这里展开。',
    '',
  ].join('\n')
}

function generateBinaryDocument(asset: BinaryLibraryAssetData): string {
  const metadata = (asset.metadata ?? {}) as Record<string, unknown>
  const metadataLines = Object.keys(metadata)
    .sort()
    .map((key): [string, unknown] => [key, metadata[key]])
  const header = frontMatter([
    ['docVersion', ASSET_DOC_VERSION],
    ['docKind', 'binary'],
    ['kind', 'lightcut-asset'],
    ['name', asset.name],
    ['path', getAssetPath(asset)],
    ['family', 'binary'],
    ['format', asset.format],
    ['mimeType', asset.content.mimeType ?? null],
    ['byteLength', asset.content.byteLength],
    ...metadataLines,
  ])
  if (asset.format === 'binary.npy')
    return [header, '', '# ' + asset.name, '', 'NPY 数值数组', ''].join('\n')
  const lines = [header, '', '# ' + asset.name, '', '## LUT 信息', '']
  if (typeof metadata.size === 'number') {
    const size = metadata.size
    lines.push(`- 尺寸：${size}³`)
  } else {
    lines.push('- 尺寸：未提供')
  }
  lines.push(`- 类型：${metadata.lutType ?? '未提供'}`)
  if ('domainMin' in metadata || 'domainMax' in metadata) {
    lines.push(
      `- 输入域：${formatJsonLike(metadata.domainMin ?? null)} → ${formatJsonLike(metadata.domainMax ?? null)}`,
    )
  }
  lines.push('', '## 用途', '', '供调色或效果纹理参数引用；正文是二进制，不在这里展开。', '')
  return lines.join('\n')
}

const UNSUPPORTED_REASON_TEXT: Record<UnsupportedLibraryAsset['reason'], string> = {
  family_not_registered: '资产族未注册',
  format_not_registered: '资产格式未注册',
}

function generateUnsupportedDocument(asset: UnsupportedLibraryAsset): string {
  const header = frontMatter([
    ['docVersion', ASSET_DOC_VERSION],
    ['docKind', 'unsupported'],
    ['kind', 'lightcut-asset'],
    ['name', asset.name],
    ['path', getAssetPath(asset)],
    ['family', asset.family],
    ['format', asset.format],
    ['byteLength', asset.content.byteLength],
    ['reason', asset.reason],
  ])
  return [
    header,
    '',
    `# ${asset.name}`,
    '',
    '## 诊断',
    '',
    `- 原因：${UNSUPPORTED_REASON_TEXT[asset.reason] ?? asset.reason}`,
    '- 可用字段：name、format、byteLength、updatedAt',
    '',
    '## 处理建议',
    '',
    '安装或升级对应资产族实现后重新打开；本工具只读，不会修改该资产。',
    '',
  ].join('\n')
}

function generateInvalidDocument(asset: InvalidLibraryAsset): string {
  const header = frontMatter([
    ['docVersion', ASSET_DOC_VERSION],
    ['docKind', 'invalid'],
    ['kind', 'lightcut-asset'],
    ['name', asset.name],
    ['path', getAssetPath(asset)],
    ['family', asset.family],
    ['format', asset.format],
    ['byteLength', asset.content.byteLength],
    ['reason', asset.reason],
    ['errorCode', asset.errorCode],
    ['errorMessage', asset.errorMessage],
  ])
  return [
    header,
    '',
    `# ${asset.name}`,
    '',
    '## 诊断',
    '',
    `- 原因：资产 Meta 无法被当前资产族解析（${asset.errorCode}）`,
    `- 错误：${asset.errorMessage}`,
    '',
    '## 处理建议',
    '',
    '检查工程中的资产 Meta 或升级对应资产族实现后重新打开；本工具只读，不会修改该资产。',
    '',
  ].join('\n')
}

/**
 * 按资产族生成 Markdown 文档。文本资产不经过本生成器（直接读磁盘正文）。
 */
export function generateAssetDocument(asset: UnifiedLibraryAssetData): GeneratedAssetDocument {
  if (isMediaAsset(asset)) {
    return {
      docKind: 'media',
      document: generateMediaDocument(asset),
      sourceUpdatedAt: asset.updatedAt,
    }
  }
  if (isFontAsset(asset)) {
    return {
      docKind: 'font',
      document: generateFontDocument(asset),
      sourceUpdatedAt: asset.updatedAt,
    }
  }
  if (isBinaryAsset(asset)) {
    return {
      docKind: 'binary',
      document: generateBinaryDocument(asset),
      sourceUpdatedAt: asset.updatedAt,
    }
  }
  if (isUnsupportedAsset(asset)) {
    return {
      docKind: 'unsupported',
      document: generateUnsupportedDocument(asset),
      sourceUpdatedAt: asset.updatedAt,
    }
  }
  if (isInvalidAsset(asset)) {
    return {
      docKind: 'invalid',
      document: generateInvalidDocument(asset),
      sourceUpdatedAt: asset.updatedAt,
    }
  }
  throw new Error(`无法为资产族生成文档: ${asset.family}`)
}

import { computeTextRevision } from '../contentRevision'
import { withProjectLibraryLock } from '@/core/directory/libraryLock'
import { splitLibraryName } from '@/core/directory/libraryName'
import { getTextByteLength, isTextFileExtension } from '@/core/text-assets/textFileDefinitions'
import { useUnifiedStore } from '@/core/unifiedStore'
import { assetRegistry } from '../registryInstance'
import { isMediaAsset, type AssetContentContext, type UnifiedLibraryAssetData } from '../types'
import { readSvgSource, writeSvgSource } from './svg'
import { AssetFileError } from './errors'
import {
  applyTextEdits,
  assertWritableLibraryPath,
  getAssetPath,
  resolveLibraryTarget,
  splitTextContent,
  type TextEditOperation,
} from './libraryFileView'

export const textFormats = [
  'text.txt',
  'text.md',
  'text.json',
  'text.glsl',
  'text.vert',
  'text.frag',
  'media.svg',
  'text.js',
]
export const maxTextBytes = 1024 * 1024

export { serializeJson } from './json'

export function canReadText(asset: { format: string; family: string }) {
  return (
    textFormats.includes(asset.format) &&
    assetRegistry.supports(asset, asset.format === 'media.svg' ? 'edit.text' : 'preview.text')
  )
}

export async function readTextSource(asset: UnifiedLibraryAssetData, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (!canReadText(asset)) throw new AssetFileError('unsupported_format', '该格式不支持正文读取')
  if (!isMediaAsset(asset)) return useUnifiedStore().ensureTextContent(asset.id, signal)
  try {
    return { success: true as const, ...(await readSvgSource(asset, maxTextBytes, signal)) }
  } catch (error) {
    signal?.throwIfAborted()
    return {
      success: false as const,
      code: error instanceof AssetFileError ? error.code : 'read_failed',
      error: error instanceof Error ? error.message : '读取 SVG 失败',
    }
  }
}

export type TextMutation = { content: string } | { edits: TextEditOperation[] }
export function mutateText(
  path: string,
  mutation: TextMutation,
  context: AssetContentContext,
  authorize: (path: string, format: string) => void,
  budget?: (bytes: number, imagePixels?: number) => void,
  refreshStorage?: () => Promise<void>,
) {
  const store = useUnifiedStore()
  const check = () => {
    context.assertActive()
    context.signal?.throwIfAborted()
  }
  check()
  assertWritableLibraryPath(path)
  const target = resolveLibraryTarget(path)
  const checkTarget = () => {
    check()
    const current = resolveLibraryTarget(path)
    if (target.kind === 'asset' && (current.kind !== 'asset' || current.asset !== target.asset))
      throw new AssetFileError('path_not_found', '原文件已变化')
    if (target.kind === 'missing') {
      if (current.kind !== 'missing') throw new AssetFileError('path_exists', '目标路径已被占用')
      if (current.parentDirectory !== target.parentDirectory)
        throw new AssetFileError('directory_not_found', '目标目录已变化')
    }
  }
  return withProjectLibraryLock(
    context,
    async (lock) => {
      checkTarget()
      if (target.kind === 'directory')
        throw new AssetFileError('is_directory', '目标必须是文本文件')
      if (target.kind === 'asset' && !assetRegistry.supports(target.asset, 'edit.text'))
        throw new AssetFileError('read_only_view', '该资产正文只读')
      const ext = splitLibraryName(target.path.split('/').at(-1)!).extension.toLowerCase()
      const format = assetRegistry.getFormatByExtension(ext)?.id
      if (
        !format ||
        !textFormats.includes(format) ||
        !(isTextFileExtension(ext) || ext === '.svg') ||
        (target.kind === 'asset' && target.asset.format !== format)
      )
        throw new AssetFileError('unsupported_extension', '不支持的文本扩展名')
      let pendingBytes: number | undefined
      let imagePixels = 0
      const beforeCommit = () => {
        checkTarget()
        authorize(target.path, format)
        if (pendingBytes !== undefined) budget?.(pendingBytes, imagePixels)
      }
      const svgGuard = {
        lock,
        signal: context.signal,
        beforeCommit,
        checkImageSize(width: number, height: number) {
          imagePixels = width * height
          beforeCommit()
        },
      }
      if (refreshStorage) await refreshStorage()
      beforeCommit()
      let content: string,
        revision: string,
        changed = true
      let edit: Omit<ReturnType<typeof applyTextEdits>, 'content'> | undefined
      if (target.kind === 'missing') {
        if (!('content' in mutation)) throw new AssetFileError('path_not_found', '编辑文件不存在')
        content = mutation.content
        validate(content)
        pendingBytes = getTextByteLength(content)
        beforeCommit()
        if (ext === '.svg') {
          revision = await writeSvgSource(target, content, context, svgGuard)
        } else {
          revision = await computeTextRevision(content, context.signal)
          beforeCommit()
          const created = await store.createTextFile({
            name: target.name,
            ext,
            parentDirectoryId: target.parentDirectory.id,
            content,
            lock,
            signal: context.signal,
            beforeCommit,
          })
          if (!created.success) throw new AssetFileError(created.code, created.error)
          target.path = getAssetPath(created.asset)
        }
      } else {
        const current = await readTextSource(target.asset, context.signal)
        if (!current.success) throw new AssetFileError(current.code, current.error)
        beforeCommit()
        if ('edits' in mutation) {
          const applied = applyTextEdits(current.content, mutation.edits)
          content = applied.content
          edit = {
            diff: applied.diff,
            appliedEdits: applied.appliedEdits,
            beforeLines: applied.beforeLines,
            afterLines: applied.afterLines,
          }
        } else content = mutation.content
        validate(content)
        revision = current.revision
        changed = content !== current.content
        if (changed) {
          pendingBytes = getTextByteLength(content)
          beforeCommit()
          if (isMediaAsset(target.asset)) {
            revision = await writeSvgSource(target.asset, content, context, svgGuard)
          } else {
            const saved = await store.saveTextContent(target.asset.id, content, {
              lock,
              signal: context.signal,
              beforeCommit,
            })
            if (!saved.success) throw new AssetFileError(saved.code, saved.error)
            revision = saved.revision
          }
        }
      }
      return {
        path: target.path,
        format,
        action: target.kind === 'missing' ? 'created' : 'updated',
        changed,
        ...(!changed ? { noChange: true } : {}),
        revision,
        byteLength: getTextByteLength(content),
        lineCount: splitTextContent(content).lines.length,
        ...edit,
        historyDescription: null,
        undoable: false as const,
      }
    },
    context.signal,
  )
}

function validate(content: string) {
  if (getTextByteLength(content) > maxTextBytes)
    throw new AssetFileError('content_too_large', '正文超过 1 MiB 上限', { maxBytes: maxTextBytes })
  if (content.includes('\0') || /[\uD800-\uDFFF]/u.test(content))
    throw new AssetFileError('invalid_data', '正文包含非法字符')
}

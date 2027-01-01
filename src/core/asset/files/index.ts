import { abortable, yieldToMain } from '@/core/utils/abortable'
import type { useUnifiedStore } from '@/core/unifiedStore'
import { splitLibraryName } from '@/core/directory/libraryName'
import { buildCanonicalDirectoryPath } from '@/core/directory/directoryPath'
import { createMediaFileImportService } from '@/core/media-import/MediaFileImportService'
import { assetPersistenceService, type AssetPersistenceContext } from '../persistence'
import { assetRegistry } from '../registryInstance'
import { createAssetFileInput } from '../registry'
import { assetRuntimeStore } from '../runtimeStore'
import {
  isBinaryAsset,
  isMediaAsset,
  isInvalidAsset,
  isUnsupportedAsset,
  type AssetContentContext,
  type UnifiedLibraryAssetData,
} from '../types'
import { splitGrepLines } from './grepPattern'
import { AssetFileError, checkBudget } from './errors'
import {
  arrayBytes,
  decodeNpy,
  encodeNpy,
  NPY_MAX_BYTES,
  type ArrayLayout,
  type NumericArray,
} from './npy'
import { encodeImage, supportsImage, readFrame, type Pixels } from './pixels'
import { inspectMedia, takeInspectedBitmap } from './probe'
import { openVideoWriter, supportsVideo, supportsVideoWriting, type VideoOptions } from './video'
import { createEffectDirectory } from './createCustomEffect'
import {
  collectDirectorySubtree,
  runLibraryCommand,
  type DirectorySubtree,
} from './libraryStructure'
import {
  formatDirectoryPath,
  getAssetPath,
  getDirectoryOwner,
  parseLibraryPath,
  resolveLibraryEntry,
  resolveLibraryTarget,
  sameLibraryEntry,
  type LibraryEntryOwner,
  type ResolvedLibraryEntry,
  type TextEditOperation,
} from './libraryFileView'
import { mutateText, serializeJson, textFormats, readTextSource, maxTextBytes } from './text'

export { AssetFileError } from './errors'
export type { NumericArray, Pixels }

type WriteInput = 'text' | 'json' | 'image' | 'video' | 'array' | 'attachment'
type Operation = 'list' | 'read' | 'write' | 'execute' | 'attachment'
export interface FileOperationContext {
  readonly store: ReturnType<typeof useUnifiedStore>
  readonly workspace: AssetPersistenceContext
  readonly signal?: AbortSignal
  /** 执行器提供的完整检查，包含工程、会话、截止时间和当前方法权限。 */
  assertActive?(): void
  refreshStorage?(): Promise<void>
  allow(operation: Operation, path: string, format?: string, input?: WriteInput): boolean
  memory(): number
  storage(): number
  /** 只从当前会话已提交的用户引用解析原图。 */
  original?(attachmentId: string): Promise<File | null>
  document?(path: string): Promise<string | null>
}

const images = ['media.png', 'media.jpg', 'media.webp']
const writableVideo = 'media.webm'
const readableImages = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'tiff'].map(
  (ext) => 'media.' + ext,
)
const readableVideos = ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'wmv', 'flv', '3gp'].map(
  (ext) => 'media.' + ext,
)
const child = (parent: string, name: string) => (parent === '/' ? '' : parent) + '/' + name
function fail(code: string, message: string): never {
  throw new AssetFileError(code, message)
}
function normalize(path: string) {
  return '/' + parseLibraryPath(path).segments.join('/')
}
function internal(path: string) {
  return path.split('/')[1]?.toLowerCase() === '__internal__'
}
function matches(path: string, root: string) {
  return path === root || path.startsWith(root === '/' ? '/' : root + '/')
}

function publicAsset(asset: UnifiedLibraryAssetData) {
  const media = isMediaAsset(asset) ? asset : undefined
  const status = isInvalidAsset(asset)
    ? 'invalid'
    : isUnsupportedAsset(asset)
      ? 'unsupported'
      : media
        ? media.mediaStatus
        : assetRuntimeStore.getState(asset.id).contentStatus
  const info = media?.metadata?.info
  const array = isBinaryAsset(asset) && asset.format === 'binary.npy' ? asset.metadata : undefined
  return {
    path: getAssetPath(asset),
    kind: 'file' as const,
    family: asset.family,
    format: asset.format,
    byteLength: asset.content.byteLength,
    updatedAt: asset.updatedAt,
    ...(media ? { mediaType: media.mediaType, duration: media.duration } : {}),
    status,
    capabilities: assetRegistry.capabilitiesFor(asset),
    ...(info
      ? {
          width: info.width,
          height: info.height,
          seconds: info.seconds,
          fps: info.fps,
          frames: info.frames,
          hasAudio: info.hasAudio,
        }
      : {}),
    ...(array ? { shape: [...(array.shape as number[])], dtype: array.dtype } : {}),
  }
}

function check(host: FileOperationContext) {
  // grep 的局部截止信号独立于执行器。没有执行器的编辑器操作直接核验工程。
  if (host.signal?.aborted) fail('cancelled', '文件操作已取消')
  if (host.assertActive) return host.assertActive()
  try {
    host.workspace.assertActive()
  } catch {
    fail('workspace_changed', '存储上下文已失效')
  }
}
function contentContext(host: FileOperationContext): AssetContentContext {
  return { ...host.workspace, signal: host.signal, assertActive: () => check(host) }
}
function command(host: FileOperationContext) {
  return {
    signal: host.signal,
    isCurrent() {
      check(host)
      return true
    },
  }
}
function requireAccess(
  host: FileOperationContext,
  op: Operation,
  path: string,
  format?: string,
  input?: WriteInput,
) {
  check(host)
  if (internal(path) && op !== 'read' && op !== 'list') fail('internal_read_only', '内部文档只读')
  if (!host.allow(op, path, format, input)) fail('permission_denied', '未授权文件操作')
}
function directory(path: string) {
  const entry = resolveLibraryEntry(path)
  if (entry.kind !== 'directory') return fail('directory_not_found', '目标必须是已有目录')
  return entry
}
function entries(host: FileOperationContext) {
  check(host)
  return [
    ...Array.from(host.store.directories.values(), (dir) => ({
      path: formatDirectoryPath(dir.id),
      kind: 'directory' as const,
      format: dir.type,
    })),
    ...host.store.getAllAssets().map(publicAsset),
  ].filter((item) => !internal(item.path))
}
function list(
  host: FileOperationContext,
  path = '/',
  filter: { recursive?: boolean; format?: string; name?: string } = {},
) {
  check(host)
  const root = directory(path).path
  requireAccess(host, 'list', root)
  return entries(host).filter(
    (item) =>
      item.path !== root &&
      matches(item.path, root) &&
      (filter.recursive || !item.path.slice(root === '/' ? 1 : root.length + 1).includes('/')) &&
      (!filter.format || item.format === filter.format) &&
      (!filter.name ||
        item.path
          .split('/')
          .at(-1)!
          .toLowerCase()
          .includes(filter.name.normalize('NFC').toLowerCase())) &&
      host.allow('list', item.path, item.format),
  )
}
/** 按目录成员遍历指定子树。路径与归属按观察时记录，assetId 仅作本次读正文的查找提示。 */
async function scan(host: FileOperationContext, path: string) {
  check(host)
  const { directory: start, path: root } = directory(path)
  requireAccess(host, 'list', root)
  const { store, signal } = host
  const items: Array<
    { path: string; format: string; owner: LibraryEntryOwner } & (
      | { kind: 'file'; family: string; assetId: string }
      | { kind: 'directory' }
    )
  > = []
  const dirs = new Set([start.id])
  let visited = 0
  for (const id of dirs) {
    for (const childId of store.directories.get(id)?.childDirIds ?? []) {
      if (++visited % 128 === 0) {
        await yieldToMain(signal)
        requireAccess(host, 'list', root)
      }
      if (store.directories.get(childId)?.parentId === id) dirs.add(childId)
    }
  }

  function location(id: string) {
    const folder = buildCanonicalDirectoryPath(id, store.directories)
    if (!folder || internal(folder) || !matches(folder, root)) return
    return { folder, owner: getDirectoryOwner(id) }
  }
  for (const id of [...dirs].reverse()) {
    const dir = store.directories.get(id)
    let current = location(id)
    if (!dir || !current) continue
    const dirPath = current.folder.slice(0, -1)
    if (id !== start.id && host.allow('list', dirPath, dir.type)) {
      items.push({ path: dirPath, format: dir.type, owner: current.owner, kind: 'directory' })
    }
    for (const assetId of store.getAssetIdsInDirectory(id)) {
      if (++visited % 128 === 0) {
        await yieldToMain(signal)
        requireAccess(host, 'list', root)
        current = location(id)
        if (!current) break
      }
      const asset = store.getAsset(assetId)
      if (!asset || asset.parentDirectoryId !== id) continue
      const path = current.folder + asset.name
      if (internal(path) || !host.allow('list', path, asset.format)) continue
      items.push({
        path,
        format: asset.format,
        owner: current.owner,
        kind: 'file',
        family: asset.family,
        assetId,
      })
    }
  }
  return { root, items }
}

function stat(host: FileOperationContext, path: string) {
  check(host)
  const entry = resolveLibraryEntry(path)
  const result =
    entry.kind === 'asset'
      ? publicAsset(entry.asset)
      : { path: entry.path, kind: 'directory' as const, format: entry.directory.type }
  requireAccess(host, 'list', entry.path, result.format)
  return result
}
function file(host: FileOperationContext, path: string, assetId?: string) {
  check(host)
  // 路径仍指向所列文件时直接按 ID 取。改名、移动、删除或原路径被占用时按路径重新解析。
  if (assetId) {
    const asset = host.store.getAsset(assetId)
    const folder =
      asset && buildCanonicalDirectoryPath(asset.parentDirectoryId, host.store.directories)
    if (asset && folder && folder + asset.name === path) {
      requireAccess(host, 'read', path, asset.format)
      return { path, asset, owner: getDirectoryOwner(asset.parentDirectoryId) }
    }
  }
  const entry = resolveLibraryEntry(path)
  if (entry.kind !== 'asset') return fail('is_directory', '需要文件路径')
  requireAccess(host, 'read', entry.path, entry.asset.format)
  return entry
}
function checkRead(
  host: FileOperationContext,
  asset: UnifiedLibraryAssetData,
  path: string,
  fixedPath = true,
) {
  requireAccess(host, 'read', path, asset.format)
  if (host.store.getAsset(asset.id) !== asset) fail('state_mismatch', '原文件已变化')
  const folder = buildCanonicalDirectoryPath(asset.parentDirectoryId, host.store.directories)
  if (!folder) fail('state_mismatch', '文件目录已变化')
  const current = folder + asset.name
  if (current === path) return
  // 正文和数组已经独立，可接受同一资产改名，但不能带出移入未授权目录的内容。
  if (fixedPath) fail('state_mismatch', '文件位置已变化')
  requireAccess(host, 'read', current, asset.format)
}
async function readSource(
  host: FileOperationContext,
  path: string,
  { execute = false, assetId }: { execute?: boolean; assetId?: string } = {},
) {
  check(host)
  path = normalize(path)
  let content: string, revision: string | null
  if (internal(path)) {
    if (execute) fail('permission_denied', '不能执行内部文档')
    requireAccess(host, 'read', path)
    content =
      (await abortable(Promise.resolve(host.document?.(path)), host.signal)) ??
      fail('path_not_found', '内部文档不存在')
    revision = null
    requireAccess(host, 'read', path)
  } else {
    const entry = file(host, path, execute ? undefined : assetId),
      asset = entry.asset
    path = entry.path
    const checkScript = (owner: typeof entry.owner) => {
      requireAccess(host, 'execute', path, asset.format)
      if (asset.format !== 'text.js' || owner !== 'library')
        fail('permission_denied', '只允许执行工程内的独立脚本')
    }
    if (execute) checkScript(entry.owner)
    const result = await readTextSource(asset, host.signal)
    checkRead(host, asset, path, execute)
    if (execute) checkScript(getDirectoryOwner(asset.parentDirectoryId))
    if (!result.success) return fail(result.code, result.error)
    content = result.content
    revision = result.revision
  }
  return { path, revision, content }
}

async function readText(
  host: FileOperationContext,
  path: string,
  { offset = 1, limit = Number.MAX_SAFE_INTEGER }: { offset?: number; limit?: number } = {},
) {
  if (![offset, limit].every((n) => Number.isSafeInteger(n) && n > 0))
    fail('invalid_arguments', '行号和数量须为正整数')
  const snapshot = await readSource(host, path)
  // 换行符归前一行，混合换行原样保留，文件末尾的换行不额外计行。
  const { content } = snapshot
  let totalLines = 0
  let start = offset === 1 ? 0 : content.length
  let end = content.length
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '\r' && content[i + 1] === '\n') i++
    else if (content[i] !== '\n' && content[i] !== '\r' && i + 1 < content.length) continue
    totalLines++
    if (totalLines === offset - 1) start = i + 1
    if (totalLines - offset + 1 === limit) end = i + 1
  }
  const truncated = start !== 0 || end !== content.length
  return {
    ...snapshot,
    content: truncated ? content.slice(start, end) : content,
    totalLines,
    truncated,
  }
}
async function search(host: FileOperationContext, pattern: string, root = '/') {
  const matches = []
  for (const item of list(host, root, { recursive: true })) {
    if (
      item.kind !== 'file' ||
      !textFormats.includes(item.format) ||
      item.byteLength > maxTextBytes ||
      !host.allow('read', item.path, item.format)
    )
      continue
    if (item.status === 'missing' || item.status === 'invalid' || item.status === 'unsupported')
      continue
    const snapshot = await readSource(host, item.path)
    for (const [index, line] of splitGrepLines(snapshot.content).entries())
      if (line.includes(pattern))
        matches.push({
          path: item.path,
          line: index + 1,
          text: line,
          revision: snapshot.revision,
        })
  }
  return matches
}
function textBudget(host: FileOperationContext, bytes: number, imagePixels = 0) {
  checkBudget(bytes, host.storage())
  checkBudget(bytes * 3 + imagePixels * 4, host.memory())
}
async function write(host: FileOperationContext, path: string, value: unknown) {
  check(host)
  path = normalize(path)
  if (typeof value !== 'string' && !path.toLowerCase().endsWith('.json'))
    fail('input_mismatch', '对象和数组仅可写入 JSON')
  const content = typeof value === 'string' ? value : serializeJson(value)
  return mutateText(
    path,
    { content },
    contentContext(host),
    (p, f) => requireAccess(host, 'write', p, f, typeof value === 'string' ? 'text' : 'json'),
    (bytes, pixels) => textBudget(host, bytes, pixels),
    host.refreshStorage,
  )
}
async function edit(host: FileOperationContext, path: string, edits: TextEditOperation[]) {
  check(host)
  if (!Array.isArray(edits) || edits.length < 1 || edits.length > 20)
    fail('invalid_arguments', '需要 1 至 20 条编辑')
  return mutateText(
    path,
    { edits },
    contentContext(host),
    (p, f) => {
      requireAccess(host, 'read', p, f)
      requireAccess(host, 'write', p, f, 'text')
    },
    (bytes, pixels) => textBudget(host, bytes, pixels),
    host.refreshStorage,
  )
}
function output(
  host: FileOperationContext,
  path: string,
  allowed: readonly string[],
  input: WriteInput,
) {
  check(host)
  if (internal(normalize(path))) fail('internal_read_only', '内部文档只读')
  const entry = resolveLibraryTarget(path)
  if (entry.kind !== 'missing') return fail('path_exists', '目标路径已被占用')
  const ext = splitLibraryName(entry.name).extension
  const format = assetRegistry.getFormatByExtension(ext)
  if (!format || !allowed.includes(format.id))
    return fail('unsupported_format', '该操作不支持目标格式')
  requireAccess(host, 'write', entry.path, format.id, input)
  const beforeCommit = () => {
    requireAccess(host, 'write', entry.path, format.id, input)
    const now = resolveLibraryTarget(entry.path)
    if (now.kind !== 'missing') fail('path_exists', '目标已存在')
    if (now.parentDirectory !== entry.parentDirectory) fail('directory_not_found', '目标目录已变化')
  }
  return { entry, format, beforeCommit }
}
async function publish(
  host: FileOperationContext,
  target: ReturnType<typeof output>,
  blob: Blob,
  dimensions?: { width: number; height: number; frames?: number },
) {
  const { entry, format, beforeCommit } = target
  beforeCommit()
  checkBudget(blob.size, Math.min(host.storage(), format.maxBytes ?? Infinity))
  const file = new File([blob], entry.name, { type: format.mimeTypes?.[0] ?? blob.type })
  const guard = () => {
    beforeCommit()
    checkBudget(file.size, host.storage())
  }
  try {
    if (dimensions) {
      const info = await abortable(
        inspectMedia(
          { ...createAssetFileInput(file, 'media'), signal: host.signal },
          format.id.slice(6),
          dimensions.frames ? 'video' : 'image',
        ),
        host.signal,
      )
      if (info.width !== dimensions.width || info.height !== dimensions.height)
        fail('invalid_data', '编码尺寸与原图不符')
      if (dimensions.frames) Object.assign(info, { frames: dimensions.frames, fps: 30 })
    }
    await host.refreshStorage?.()
    guard()
  } catch (error) {
    takeInspectedBitmap(file)?.close()
    throw error
  }
  const options = {
    projectId: host.workspace.projectId,
    signal: host.signal,
    beforeCommit: guard,
    nameConflict: 'error' as const,
  }
  const asset =
    format.family === 'media'
      ? await createMediaFileImportService(host.store).importFile(file, entry.parentDirectory.id, {
          ...options,
          readPersisted: !!dimensions?.frames,
          waitUntilReady: true,
        })
      : await assetPersistenceService.importFile({
          ...options,
          file,
          targetDirectoryId: entry.parentDirectory.id,
          familyHint: 'binary',
        })
  return {
    path: getAssetPath(asset),
    format: asset.format,
    byteLength: asset.content.byteLength,
    changed: true,
    undoable: false,
  }
}
async function writeArray(host: FileOperationContext, path: string, value: NumericArray) {
  const target = output(host, path, ['binary.npy'], 'array')
  checkBudget(arrayBytes(value), host.storage())
  const data = await encodeNpy(value, host.memory(), host.signal)
  return publish(host, target, new Blob([data]))
}
async function readArray(host: FileOperationContext, path: string) {
  const { asset, path: actual } = file(host, path)
  if (!isBinaryAsset(asset) || asset.format !== 'binary.npy' || !asset.metadata)
    return fail('unsupported_format', '需要 NPY 文件')
  const { byteLength } = asset.content
  const layout = asset.metadata as unknown as ArrayLayout
  checkBudget(byteLength, Math.min(host.memory(), NPY_MAX_BYTES))
  const { content } = await assetPersistenceService.readContent(asset, { signal: host.signal })
  if (content.kind !== 'binary' || content.value.size !== byteLength)
    return fail('invalid_data', '数组长度与登记信息不符')
  check(host)
  const data = new Uint8Array(await abortable(content.value.arrayBuffer(), host.signal))
  const array = await decodeNpy(data, layout, host.signal)
  checkRead(host, asset, actual, false)
  return array
}
async function writeImage(host: FileOperationContext, path: string, pixels: Pixels) {
  const target = output(host, path, images, 'image')
  checkBudget(1, host.storage())
  return publish(
    host,
    target,
    await encodeImage(pixels, target.format.mimeTypes![0]!, host.memory(), host.signal).catch(
      (error) => {
        check(host)
        throw error
      },
    ),
    pixels,
  )
}
function audioFile(host: FileOperationContext, path: string) {
  const { asset, path: actual } = file(host, path)
  if (
    !isMediaAsset(asset) ||
    (asset.mediaType !== 'audio' && asset.mediaType !== 'video') ||
    !assetRegistry.supports(asset, 'timeline.audio')
  )
    return fail('unsupported_format', '需要可读音频或带音轨的视频')
  return { asset, path: actual }
}
function visualFile(host: FileOperationContext, path: string) {
  const { asset, path: actual } = file(host, path)
  if (
    !isMediaAsset(asset) ||
    ![...readableImages, ...readableVideos].includes(asset.format) ||
    !assetRegistry.supports(asset, 'preview.media')
  )
    return fail('unsupported_format', '需要可读图片或视频')
  return { asset, path: actual }
}
async function frame(
  host: FileOperationContext,
  path: string,
  index?: number,
  pixelFormat?: 'gray8',
) {
  const { asset, path: actual } = visualFile(host, path)
  if ((asset.mediaType === 'video') !== (index !== undefined))
    fail('invalid_arguments', '仅视频需要源帧序号')
  if (asset.mediaStatus !== 'ready') {
    await host.store.ensureMediaReady(asset.id, host.signal)
    checkRead(host, asset, actual)
  }
  const pixels = await readFrame(asset, index ?? 0, host.memory(), pixelFormat, host.signal)
  checkRead(host, asset, actual)
  if (asset.mediaStatus === 'missing') fail('not_ready', '请先恢复原始媒体文件。')
  return pixels
}
async function createVideo(
  host: FileOperationContext,
  path: string,
  options: VideoOptions,
  onCleanupError?: (error: unknown) => void,
) {
  const target = output(host, path, [writableVideo], 'video')
  const { width, height } = options
  const writer = await openVideoWriter(options, {
    ...contentContext(host),
    memory: () => host.memory(),
    storage: () => host.storage(),
    onCleanupError,
    publish: (blob, frames) => publish(host, target, blob, { width, height, frames }),
  })
  return writer
}
async function importAttachment(host: FileOperationContext, id: string, parent: string) {
  requireAccess(host, 'attachment', normalize(parent))
  const dir = directory(parent)
  const original = await abortable(Promise.resolve(host.original?.(id)), host.signal)
  if (!original) return fail('permission_denied', '当前会话未引用这张用户原图')
  const format = assetRegistry.getFormatByExtension(
    splitLibraryName(original.name).extension,
    'media',
  )
  if (!format || !readableImages.includes(format.id))
    return fail('unsupported_format', '只允许导入原图')
  const guard = (name: string) => {
    requireAccess(host, 'attachment', dir.path)
    requireAccess(host, 'write', child(dir.path, name), format.id, 'attachment')
    if (directory(dir.path).directory !== dir.directory)
      fail('directory_not_found', '目标目录已变化')
    checkBudget(original.size, host.storage())
  }
  await host.refreshStorage?.()
  guard(original.name)
  const asset = await createMediaFileImportService(host.store).importFile(
    original,
    dir.directory.id,
    {
      waitUntilReady: true,
      projectId: host.workspace.projectId,
      signal: host.signal,
      beforeCommit: guard,
      nameConflict: 'copy',
    },
  )
  return {
    path: getAssetPath(asset),
    format: asset.format,
    byteLength: asset.content.byteLength,
    changed: true,
    undoable: false,
  }
}
function treeAccess(
  host: FileOperationContext,
  source: ResolvedLibraryEntry,
  { to, preview, subtree }: { to?: string; preview?: boolean; subtree?: DirectorySubtree },
) {
  if (internal(source.path)) fail('internal_read_only', '内部文档只读')
  function verify(path: string, format: string) {
    requireAccess(host, preview ? 'list' : 'write', path, format)
    if (to) requireAccess(host, 'write', to + path.slice(source.path.length), format)
  }
  if (source.kind === 'asset') return verify(source.path, source.asset.format)
  const { directories, assets } = subtree ?? collectDirectorySubtree(source.directory)
  for (const dir of directories) verify(formatDirectoryPath(dir.id), dir.type)
  for (const asset of assets) verify(getAssetPath(asset), asset.format)
}
async function move(host: FileOperationContext, paths: string[], targetDir: string) {
  check(host)
  return runLibraryCommand(
    'move',
    { paths, targetDir },
    {
      ...command(host),
      beforeMove: (source, to) => treeAccess(host, source, { to }),
    },
  )
}
async function rename(host: FileOperationContext, path: string, destination: string) {
  check(host)
  const to = normalize(destination)
  const source = resolveLibraryEntry(path)
  treeAccess(host, source, { to })
  const parentPath = to.slice(0, to.lastIndexOf('/')) || '/'
  const parent = directory(parentPath)
  const name = to.split('/').at(-1)!
  if (!source.parentPath || !name) fail('root_protected', '不能移动根目录')
  if (parent.path === source.parentPath)
    return runLibraryCommand(
      'rename',
      { path, newName: name },
      { ...command(host), checkEntry: (current) => treeAccess(host, current, { to }) },
    )
  const entry = source.kind === 'directory' ? source.directory : source.asset
  const item = { id: entry.id, type: source.kind }

  await host.store.relocateItemWithHistory(
    item,
    { parentId: directory(source.parentPath).directory.id, name: entry.name },
    { parentId: parent.directory.id, name },
    () => {
      if (directory(parentPath).directory !== parent.directory)
        fail('directory_not_found', '目标目录已变化')
      const current = resolveLibraryEntry(path)
      if (!sameLibraryEntry(source, current)) fail('path_not_found', '原项目已变化')
      treeAccess(host, current, { to: child(parent.path, name) })
    },
    host.signal,
  )
  return { path: child(parent.path, name), previousPath: source.path, changed: true }
}
async function mkdir(host: FileOperationContext, path: string, parents = false) {
  const parsed = parseLibraryPath(path)
  for (let i = 1; i <= parsed.segments.length; i++)
    if (parents || i === parsed.segments.length)
      requireAccess(host, 'write', '/' + parsed.segments.slice(0, i).join('/'))
  return runLibraryCommand('mkdir', { path, parents }, command(host))
}
async function createEffect(host: FileOperationContext, path: string) {
  requireAccess(host, 'write', normalize(path), 'custom-effect')
  const target = resolveLibraryTarget(path)
  if (target.kind !== 'missing') return fail('path_exists', '目标已存在')
  return createEffectDirectory(
    { parentPath: target.parentPath, name: target.name },
    {
      ...command(host),
      beforeCommit: () => requireAccess(host, 'write', normalize(path), 'custom-effect'),
    },
  )
}
async function remove(
  host: FileOperationContext,
  path: string,
  options: { confirm?: boolean; recursive?: boolean } = {},
) {
  check(host)
  const preview = !options.confirm
  return runLibraryCommand(
    'delete',
    { ...options, path },
    {
      ...command(host),
      checkEntry: (current, subtree) => treeAccess(host, current, { preview, subtree }),
    },
  )
}
async function available(
  host: FileOperationContext,
  path: string,
  width?: number,
  height?: number,
) {
  check(host)
  path = normalize(path)
  const allowed = (input: WriteInput) => (format: string) =>
    !internal(path) && !!assetRegistry.getFormat(format) && host.allow('write', path, format, input)
  const videos =
    allowed('video')(writableVideo) &&
    (width === undefined && height === undefined
      ? await supportsVideoWriting(host.signal)
      : await supportsVideo(width ?? 640, height ?? 360, undefined, host.signal))
      ? [writableVideo]
      : []
  const image = []
  for (const format of images) {
    check(host)
    if (
      allowed('image')(format) &&
      (await supportsImage(assetRegistry.getFormat(format)!.format.mimeTypes![0]!, host.signal))
    )
      image.push(format)
  }
  check(host)
  return {
    text: textFormats.filter(allowed('text')),
    json: ['text.json'].filter(allowed('json')),
    array: ['binary.npy'].filter(allowed('array')),
    image,
    video: videos,
  }
}

function script(ctx: FileOperationContext, path: string) {
  return readSource(ctx, path, { execute: true })
}
export const assetFiles = Object.freeze({
  list,
  scan,
  stat,
  search,
  readSource,
  readText,
  script,
  write,
  edit,
  writeArray,
  readArray,
  writeImage,
  visualFile,
  audioFile,
  frame,
  createVideo,
  importAttachment,
  move,
  rename,
  mkdir,
  createEffect,
  remove,
  available,
})

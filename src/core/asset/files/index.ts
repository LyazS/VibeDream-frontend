import { abortable, yieldToMain } from '@/core/utils/abortable'
import { useUnifiedStore } from '@/core/unifiedStore'
import { splitLibraryName } from '@/core/directory/libraryName'
import { createMediaFileImportService } from '@/core/media-import/MediaFileImportService'
import { assetPersistenceService } from '../persistence'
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
import { inspectMedia } from './probe'
import { openVideoWriter, supportsVideo, type VideoOptions } from './video'
import { createEffectDirectory } from './createCustomEffect'
import { runLibraryCommand } from './libraryStructure'
import {
  formatDirectoryPath,
  getAssetPath,
  parseLibraryPath,
  resolveLibraryEntry,
  resolveLibraryTarget,
  splitTextContent,
  type TextEditOperation,
} from './libraryFileView'
import {
  mutateText,
  serializeJson,
  textFormats,
  canReadText,
  readTextSource,
  maxTextBytes,
} from './text'

export { AssetFileError } from './errors'
export type { NumericArray, Pixels }

type WriteInput = 'text' | 'json' | 'image' | 'video' | 'array' | 'attachment'
type Operation = 'list' | 'read' | 'write' | 'execute' | 'attachment'
export interface AssetFileHost extends AssetContentContext {
  allow(operation: Operation, path: string, format?: string, input?: WriteInput): boolean
  memory(): number
  storage(): number
  /** 只从当前会话已提交的用户引用解析原图。 */
  original?(attachmentId: string): Promise<File | null>
  document?(path: string): Promise<string | null>
  onChange?(change: { path: string; format: string; byteLength: number; undoable: false }): void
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
  const status = isInvalidAsset(asset)
    ? 'invalid'
    : isUnsupportedAsset(asset)
      ? 'unsupported'
      : isMediaAsset(asset)
        ? asset.mediaStatus
        : assetRuntimeStore.getState(asset.id).contentStatus
  const info = isMediaAsset(asset) ? asset.metadata?.info : undefined
  const array = isBinaryAsset(asset) && asset.format === 'binary.npy' ? asset.metadata : undefined
  return {
    path: getAssetPath(asset),
    kind: 'file' as const,
    family: asset.family,
    format: asset.format,
    byteLength: asset.content.byteLength,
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

export function createAssetFileService(host: AssetFileHost) {
  const store = useUnifiedStore()
  const scope = store.captureLibraryContext()
  const writers = new Set<{ abort(): Promise<void> }>()
  let disposed = false
  function check() {
    if (host.signal?.aborted || disposed) fail('cancelled', '文件操作已取消')
    if (
      !scope.projectId ||
      scope.projectId !== host.projectId ||
      scope.workspaceKey !== host.workspaceKey
    )
      fail('workspace_changed', '工程上下文不匹配')
    try {
      scope.assertActive()
    } catch {
      fail('workspace_changed', '工程已切换')
    }
    host.assertActive()
  }
  const context = { ...scope, signal: host.signal, assertActive: check }
  const command = {
    signal: host.signal,
    isCurrent() {
      check()
      return true
    },
  }
  function requireAccess(op: Operation, path: string, format?: string, input?: WriteInput) {
    check()
    if (internal(path) && op !== 'read' && op !== 'list') fail('internal_read_only', '内部文档只读')
    if (!host.allow(op, path, format, input)) fail('permission_denied', '未授权文件操作')
  }
  function directory(path: string) {
    const entry = resolveLibraryEntry(path)
    if (entry.kind !== 'directory') return fail('directory_not_found', '目标必须是已有目录')
    return entry
  }
  function entries() {
    check()
    return [
      ...Array.from(store.directories.values(), (dir) => ({
        path: formatDirectoryPath(dir.id),
        kind: 'directory' as const,
        format: dir.type,
      })),
      ...store.getAllAssets().map(publicAsset),
    ].filter((item) => !internal(item.path))
  }
  function list(path = '/', filter: { recursive?: boolean; format?: string; name?: string } = {}) {
    check()
    const root = directory(path).path
    requireAccess('list', root)
    return entries().filter(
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
  /** 搜索按批枚举。返回前核对原对象和路径版本，不把跨两次编辑的结果交给调用方。 */
  async function scan(path: string) {
    check()
    const root = directory(path).path
    requireAccess('list', root)
    const dirs = [...store.directories.values()]
    const assets = store.getAllAssets()
    const versions = [...dirs, ...assets].map((item) => ({
      item,
      name: item.name,
      parent: 'parentId' in item ? item.parentId : item.parentDirectoryId,
      version: 'updatedAt' in item ? item.updatedAt : undefined,
    }))
    const verify = () => {
      check()
      const current = [...store.directories.values(), ...store.getAllAssets()]
      if (
        current.length !== versions.length ||
        versions.some(
          ({ item, name, parent, version }, i) =>
            current[i] !== item ||
            item.name !== name ||
            ('parentId' in item ? item.parentId : item.parentDirectoryId) !== parent ||
            ('updatedAt' in item && item.updatedAt !== version),
        )
      )
        fail('state_mismatch', '扫描期间素材库已变化')
    }
    const result: ReturnType<typeof entries> = []
    for (const [i, { item }] of versions.entries()) {
      if (i && i % 128 === 0) {
        await yieldToMain(host.signal)
        check()
      }
      const info =
        'parentId' in item
          ? { path: formatDirectoryPath(item.id), kind: 'directory' as const, format: item.type }
          : publicAsset(item)
      if (
        info.path !== root &&
        matches(info.path, root) &&
        !internal(info.path) &&
        host.allow('list', info.path, info.format)
      )
        result.push(info)
    }
    verify()
    return { items: result, verify }
  }

  function stat(path: string) {
    check()
    const entry = resolveLibraryEntry(path)
    const result =
      entry.kind === 'asset'
        ? publicAsset(entry.asset)
        : { path: entry.path, kind: 'directory' as const, format: entry.directory.type }
    requireAccess('list', entry.path, result.format)
    return result
  }
  function file(path: string) {
    check()
    const entry = resolveLibraryEntry(path)
    if (entry.kind !== 'asset') return fail('is_directory', '需要文件路径')
    requireAccess('read', entry.path, entry.asset.format)
    return entry
  }
  function checkRead(asset: UnifiedLibraryAssetData, path: string) {
    requireAccess('read', path, asset.format)
    if (store.getAsset(asset.id) !== asset || getAssetPath(asset) !== path)
      fail('workspace_changed', '文件位置已变化')
  }
  async function readText(
    path: string,
    window?: { offset: number; limit: number },
    execute = false,
  ) {
    check()
    path = normalize(path)
    let content: string, revision: string | null
    if (internal(path)) {
      if (execute) fail('permission_denied', '不能执行内部文档')
      requireAccess('read', path)
      content =
        (await abortable(Promise.resolve(host.document?.(path)), host.signal)) ??
        fail('path_not_found', '内部文档不存在')
      revision = null
      requireAccess('read', path)
    } else {
      const entry = file(path),
        asset = entry.asset
      path = entry.path
      if (!canReadText(asset)) return fail('unsupported_format', '仅可读取文本正文')
      const authorize = () => {
        requireAccess('read', path, asset.format)
        if (execute) {
          requireAccess('execute', path, asset.format)
          if (asset.format !== 'text.js' || entry.owner !== 'library')
            fail('permission_denied', '只允许执行工程内的独立脚本')
        }
      }
      authorize()
      const result = await readTextSource(asset, host.signal)
      authorize()
      if (getAssetPath(asset) !== path || store.getAsset(asset.id) !== asset)
        fail('workspace_changed', '文件位置已变化')
      if (!result.success) return fail(result.code, result.error)
      content = result.content
      revision = result.revision
    }
    const { lines, style } = splitTextContent(content)
    const { offset, limit } = window ?? { offset: 1, limit: lines.length || 1 }
    if (![offset, limit].every((n) => Number.isSafeInteger(n) && n > 0))
      fail('invalid_arguments', '行号和数量须为正整数')
    const page = lines.slice(offset - 1, offset - 1 + limit)
    return {
      path,
      revision,
      totalLines: lines.length,
      offset,
      lines: page,
      content: window ? page.join(style.eol) : content,
      truncated: offset - 1 + page.length < lines.length,
    }
  }
  async function search(pattern: string, root = '/') {
    const matches = []
    for (const item of list(root, { recursive: true })) {
      if (
        item.kind !== 'file' ||
        !textFormats.includes(item.format) ||
        item.byteLength > maxTextBytes ||
        !host.allow('read', item.path, item.format)
      )
        continue
      if (item.status === 'missing' || item.status === 'invalid' || item.status === 'unsupported')
        continue
      const snapshot = await readText(item.path)
      for (const [index, line] of snapshot.lines.entries())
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
  function record<T extends { path: string; format: string; byteLength: number; changed: boolean }>(
    result: T,
  ) {
    if (result.changed)
      host.onChange?.({
        path: result.path,
        format: result.format,
        byteLength: result.byteLength,
        undoable: false,
      })
    return result
  }
  function textBudget(bytes: number, imagePixels = 0) {
    checkBudget(bytes, host.storage())
    checkBudget(bytes * 3 + imagePixels * 4, host.memory())
  }
  async function write(path: string, value: unknown) {
    check()
    path = normalize(path)
    if (typeof value !== 'string' && !path.toLowerCase().endsWith('.json'))
      fail('input_mismatch', '对象和数组仅可写入 JSON')
    const content = typeof value === 'string' ? value : serializeJson(value)
    return record(
      await mutateText(
        path,
        { content },
        context,
        (p, f) => requireAccess('write', p, f, typeof value === 'string' ? 'text' : 'json'),
        textBudget,
      ),
    )
  }
  async function edit(path: string, edits: TextEditOperation[]) {
    check()
    if (!Array.isArray(edits) || edits.length < 1 || edits.length > 20)
      fail('invalid_arguments', '需要 1 至 20 条编辑')
    return record(
      await mutateText(
        path,
        { edits },
        context,
        (p, f) => {
          requireAccess('read', p, f)
          requireAccess('write', p, f, 'text')
        },
        textBudget,
      ),
    )
  }
  function output(path: string, allowed: readonly string[], input: WriteInput) {
    check()
    if (internal(normalize(path))) fail('internal_read_only', '内部文档只读')
    const entry = resolveLibraryTarget(path)
    if (entry.kind !== 'missing') return fail('path_exists', '目标路径已被占用')
    const ext = splitLibraryName(entry.name).extension
    const format = assetRegistry.getFormatByExtension(ext)
    if (!format || !allowed.includes(format.id))
      return fail('unsupported_format', '该操作不支持目标格式')
    requireAccess('write', entry.path, format.id, input)
    const beforeCommit = () => {
      requireAccess('write', entry.path, format.id, input)
      const now = resolveLibraryTarget(entry.path)
      if (now.kind !== 'missing') fail('path_exists', '目标已存在')
      if (now.parentDirectory !== entry.parentDirectory)
        fail('directory_not_found', '目标目录已变化')
    }
    return { entry, format, beforeCommit }
  }
  async function publish(
    target: ReturnType<typeof output>,
    blob: Blob,
    dimensions?: { width: number; height: number; frames?: number },
  ) {
    const { entry, format, beforeCommit } = target
    beforeCommit()
    checkBudget(blob.size, Math.min(host.storage(), format.maxBytes ?? Infinity))
    const file = new File([blob], entry.name, { type: format.mimeTypes?.[0] ?? blob.type })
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
    const guard = () => {
      beforeCommit()
      checkBudget(file.size, host.storage())
    }
    const options = {
      projectId: host.projectId,
      signal: host.signal,
      beforeCommit: guard,
      nameConflict: 'error' as const,
    }
    const asset =
      format.family === 'media'
        ? await createMediaFileImportService(store).importFile(file, entry.parentDirectory.id, {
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
    return record({
      path: getAssetPath(asset),
      format: asset.format,
      byteLength: asset.content.byteLength,
      changed: true,
      undoable: false,
    })
  }
  async function writeArray(path: string, value: NumericArray) {
    const target = output(path, ['binary.npy'], 'array')
    checkBudget(arrayBytes(value), host.storage())
    const data = encodeNpy(value, host.memory())
    return publish(target, new Blob([data]))
  }
  async function readArray(path: string) {
    const { asset, path: actual } = file(path)
    if (!isBinaryAsset(asset) || asset.format !== 'binary.npy' || !asset.metadata)
      return fail('unsupported_format', '需要 NPY 文件')
    checkBudget(asset.content.byteLength, Math.min(host.memory(), NPY_MAX_BYTES))
    const { content } = await assetPersistenceService.readContent(asset, { signal: host.signal })
    if (content.kind !== 'binary' || content.value.size !== asset.content.byteLength)
      return fail('invalid_data', '数组长度与登记信息不符')
    checkRead(asset, actual)
    const data = new Uint8Array(await abortable(content.value.arrayBuffer(), host.signal))
    checkRead(asset, actual)
    return decodeNpy(data, asset.metadata as unknown as ArrayLayout)
  }
  async function writeImage(path: string, pixels: Pixels) {
    const target = output(path, images, 'image')
    checkBudget(1, host.storage())
    return publish(
      target,
      await encodeImage(pixels, target.format.mimeTypes![0]!, host.memory(), host.signal).catch(
        (error) => {
          check()
          throw error
        },
      ),
      pixels,
    )
  }
  function visualFile(path: string) {
    const { asset, path: actual } = file(path)
    if (
      !isMediaAsset(asset) ||
      ![...readableImages, ...readableVideos].includes(asset.format) ||
      !assetRegistry.supports(asset, 'preview.media')
    )
      return fail('unsupported_format', '需要可读图片或视频')
    return { asset, path: actual }
  }
  async function frame(path: string, index = 0, pixelFormat?: 'gray8') {
    const { asset, path: actual } = visualFile(path)
    await abortable(store.ensureMediaReady(asset.id), host.signal)
    checkRead(asset, actual)
    const pixels = await readFrame(asset, index, host.memory(), pixelFormat, host.signal)
    checkRead(asset, actual)
    return pixels
  }
  async function createVideo(path: string, options: VideoOptions) {
    const target = output(path, [writableVideo], 'video')
    const { width, height } = options
    const writer = await openVideoWriter(options, {
      ...context,
      memory: () => host.memory(),
      storage: () => host.storage(),
      publish: (blob, frames) => publish(target, blob, { width, height, frames }),
    })
    writers.add(writer)
    return {
      write: writer.write,
      async abort() {
        writers.delete(writer)
        await writer.abort()
      },
      async finish() {
        try {
          return await writer.finish()
        } finally {
          writers.delete(writer)
        }
      },
    }
  }
  async function importAttachment(id: string, parent: string) {
    requireAccess('attachment', normalize(parent))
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
      requireAccess('attachment', dir.path)
      requireAccess('write', child(dir.path, name), format.id, 'attachment')
      if (directory(dir.path).directory !== dir.directory)
        fail('directory_not_found', '目标目录已变化')
      checkBudget(original.size, host.storage())
    }
    guard(original.name)
    const asset = await createMediaFileImportService(store).importFile(original, dir.directory.id, {
      waitUntilReady: true,
      projectId: host.projectId,
      signal: host.signal,
      beforeCommit: guard,
      nameConflict: 'copy',
    })
    return record({
      path: getAssetPath(asset),
      format: asset.format,
      byteLength: asset.content.byteLength,
      changed: true,
      undoable: false,
    })
  }
  function entryObject(entry: ReturnType<typeof resolveLibraryEntry>) {
    return entry.kind === 'directory' ? entry.directory : entry.asset
  }
  function treeAccess(
    path: string,
    to?: string,
    preview = false,
    original?: ReturnType<typeof resolveLibraryEntry>,
  ) {
    const source = resolveLibraryEntry(path)
    if (original && entryObject(source) !== entryObject(original))
      fail('path_not_found', '原项目已变化')
    if (internal(source.path)) fail('internal_read_only', '内部文档只读')
    for (const item of entries())
      if (matches(item.path, source.path)) {
        requireAccess(preview ? 'list' : 'write', item.path, item.format)
        if (to) requireAccess('write', to + item.path.slice(source.path.length), item.format)
      }
    return source
  }
  async function move(paths: string[], targetDir: string) {
    check()
    if (!Array.isArray(paths) || paths.length < 1 || paths.length > 50)
      fail('invalid_arguments', '需要 1 至 50 个路径')
    const target = directory(targetDir)
    const sources = paths.map((path) => resolveLibraryEntry(path))
    const beforeMove = () => {
      if (directory(targetDir).directory !== target.directory)
        fail('directory_not_found', '目标目录已变化')
      for (const source of sources) {
        treeAccess(source.path, child(target.path, source.path.split('/').at(-1)!), false, source)
      }
    }
    beforeMove()
    return runLibraryCommand('move', { paths, targetDir }, { ...command, beforeMove })
  }
  async function rename(path: string, destination: string) {
    check()
    const to = normalize(destination)
    const source = treeAccess(path, to)
    const parentPath = to.slice(0, to.lastIndexOf('/')) || '/'
    const parent = directory(parentPath)
    const name = to.split('/').at(-1)!
    if (!source.parentPath || !name) fail('root_protected', '不能移动根目录')
    if (parent.path === source.parentPath)
      return runLibraryCommand(
        'rename',
        { path, newName: name },
        { ...command, beforeCommit: () => treeAccess(path, to, false, source) },
      )
    const entry = source.kind === 'directory' ? source.directory : source.asset
    const item = { id: entry.id, type: source.kind }

    await store.relocateItemWithHistory(
      item,
      { parentId: directory(source.parentPath).directory.id, name: entry.name },
      { parentId: parent.directory.id, name },
      () => {
        if (directory(parentPath).directory !== parent.directory)
          fail('directory_not_found', '目标目录已变化')
        treeAccess(path, child(parent.path, name), false, source)
      },
      host.signal,
    )
    return { path: child(parent.path, name), previousPath: source.path, changed: true }
  }
  async function mkdir(path: string, parents = false) {
    const parsed = parseLibraryPath(path)
    for (let i = 1; i <= parsed.segments.length; i++)
      if (parents || i === parsed.segments.length)
        requireAccess('write', '/' + parsed.segments.slice(0, i).join('/'))
    return runLibraryCommand('mkdir', { path, parents }, command)
  }
  async function createEffect(path: string) {
    requireAccess('write', normalize(path), 'custom-effect')
    const target = resolveLibraryTarget(path)
    if (target.kind !== 'missing') return fail('path_exists', '目标已存在')
    return createEffectDirectory(
      { parentPath: target.parentPath, name: target.name },
      { ...command, beforeCommit: () => requireAccess('write', normalize(path), 'custom-effect') },
    )
  }
  async function remove(path: string, options: { confirm?: boolean; recursive?: boolean } = {}) {
    check()
    const source = treeAccess(path, undefined, !options.confirm)
    return runLibraryCommand(
      'delete',
      { ...options, path },
      { ...command, beforeCommit: () => treeAccess(path, undefined, false, source) },
    )
  }
  async function available(path: string, width = 640, height = 360) {
    check()
    path = normalize(path)
    const allowed = (input: WriteInput) => (format: string) =>
      !internal(path) &&
      !!assetRegistry.getFormat(format) &&
      host.allow('write', path, format, input)
    const videos =
      allowed('video')(writableVideo) &&
      (await abortable(supportsVideo(width, height), host.signal))
        ? [writableVideo]
        : []
    const image = []
    for (const format of images) {
      check()
      if (
        allowed('image')(format) &&
        (await supportsImage(assetRegistry.getFormat(format)!.format.mimeTypes![0]!, host.signal))
      )
        image.push(format)
    }
    check()
    return {
      text: textFormats.filter(allowed('text')),
      json: ['text.json'].filter(allowed('json')),
      array: ['binary.npy'].filter(allowed('array')),
      image,
      video: videos,
    }
  }
  async function close() {
    disposed = true
    await Promise.all([...writers].map((w) => w.abort()))
    writers.clear()
  }
  check()
  return {
    list,
    scan,
    stat,
    search,
    readText: (path: string, window?: { offset: number; limit: number }) => readText(path, window),
    script: (path: string) => readText(path, undefined, true),
    write,
    edit,
    writeArray,
    readArray,
    writeImage,
    visualFile,
    frame,
    createVideo,
    importAttachment,
    move,
    rename,
    mkdir,
    createEffect,
    remove,
    available,
    close,
  }
}

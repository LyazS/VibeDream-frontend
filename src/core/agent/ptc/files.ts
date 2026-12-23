import { timecodeToFrames } from '@/core/utils/timeUtils'
import { resolveLibraryEntry, parseLibraryPath } from '@/core/asset/files/libraryFileView'
import type { ToolExecutionContext } from '../tools/types'
import type { Request, Response } from './protocol'
import { original, readVisual } from './media'
import { grep, glob, stat } from './catalog'
import { createAssetFileService, AssetFileError } from '@/core/asset/files'
import { textFormats } from '@/core/asset/files/text'
import { assetRegistry } from '@/core/asset/registryInstance'
import { splitLibraryName } from '@/core/directory/libraryName'
import { useUnifiedStore } from '@/core/unifiedStore'
import { check, record, PtcError } from './protocol'
import type { Change, RunFailure, TextRead } from './sdk.generated'

const codes: Record<string, RunFailure['code']> = {
  invalid_arguments: 'invalid_arguments',
  writer_closed: 'invalid_handle',
  invalid_path: 'path_invalid',
  invalid_name: 'path_invalid',
  invalid_target: 'path_invalid',
  duplicate_item: 'path_invalid',
  invalid_move: 'path_invalid',
  state_mismatch: 'match_failed',
  directory_not_empty: 'directory_not_empty',
  root_protected: 'root_protected',
  not_ready: 'asset_not_ready',
  encoder_unavailable: 'unavailable',
  invalid_pattern: 'invalid_pattern',
  invalid_extension: 'unsupported_extension',
  name_conflict: 'path_exists',
  nested_effect: 'effect_package_invalid',
  invalid_parent: 'effect_package_invalid',
  effect_package_invalid: 'effect_package_invalid',
  internal_read_only: 'read_only',
  read_only_view: 'read_only',
  permission_denied: 'unavailable',
  input_mismatch: 'invalid_content_type',
  invalid_data: 'invalid_value',
  content_too_large: 'text_too_large',
  resource_limit: 'invalid_range',
  unsupported_format: 'unsupported_asset_type',
  is_directory: 'unsupported_asset_type',
  path_invalid: 'path_invalid',
  path_not_found: 'path_not_found',
  path_exists: 'path_exists',
  directory_not_found: 'directory_not_found',
  unsupported_extension: 'unsupported_extension',
  content_missing: 'content_missing',
  workspace_changed: 'workspace_changed',
  cancelled: 'cancelled',
  read_failed: 'read_failed',
  persistence_failed: 'persistence_failed',
}

export function asFailure(error: unknown): RunFailure {
  if (error instanceof PtcError)
    return {
      code: error.code,
      message: error.message,
      ...error.issue,
      ...(error.details && { details: error.details }),
    }
  if (error instanceof Error && 'toolCode' in error && typeof error.toolCode === 'string') {
    const serviceCodes: Record<string, RunFailure['code']> = {
      invalid_group: 'group_not_supported',
      group_not_supported: 'group_not_supported',
      item_type_unsupported: 'unsupported_clip_type',
      match_failed: 'match_failed',
      clip_not_found: 'clip_not_found',
      invalid_patch_path: 'invalid_property',
      effect_param_not_found: 'invalid_property',
      effect_slot_source_invalid: 'invalid_binding',
      time_out_of_range: 'time_out_of_range',
      invalid_arguments: 'invalid_arguments',
    }
    return { code: serviceCodes[error.toolCode] ?? 'invalid_value', message: error.message }
  }
  if (error instanceof AssetFileError)
    return { code: codes[error.code] ?? 'internal_error', message: error.message }
  return { code: 'internal_error', message: '编辑器操作失败，请重新读取工程状态' }
}

export function createFiles(
  store: ReturnType<typeof useUnifiedStore>,
  context: ToolExecutionContext,
  assertActive: () => void,
  changes: Change[],
  document: () => string,
) {
  const { signal } = context
  const scope = store.captureLibraryContext()
  const fs = createAssetFileService({
    ...scope,
    signal,
    assertActive,
    allow(operation, _path, format, input) {
      if (operation === 'execute') return format === 'text.js'
      if (operation === 'write' && (input === 'text' || input === 'json'))
        return !!format && textFormats.includes(format)
      return (
        operation === 'read' ||
        operation === 'list' ||
        operation === 'write' ||
        operation === 'attachment'
      )
    },
    original: (id) => original(context, id, assertActive),
    document: async (path) => (path === '/__internal__/sdk/README.md' ? document() : null),
    memory: () => 640 * 1024 ** 2,
    storage: () => available,
  })
  let available = 0
  async function refresh() {
    const estimate = await navigator.storage?.estimate?.()
    available = (estimate?.quota ?? Number.MAX_SAFE_INTEGER) - (estimate?.usage ?? 0)
    assertActive()
  }
  async function readText(path: unknown, opts: unknown = {}): Promise<TextRead> {
    check(typeof path === 'string')
    record(opts, ['offset', 'limit'])
    const { offset = 1, limit = Number.MAX_SAFE_INTEGER } = opts
    check(
      typeof offset === 'number' &&
        Number.isSafeInteger(offset) &&
        offset > 0 &&
        typeof limit === 'number' &&
        Number.isSafeInteger(limit) &&
        limit > 0,
      '行号和数量须为正整数',
    )
    const snapshot = await fs.readText(path)
    // 对同一个完整快照分页，保留混合换行和尾换行。
    const lines = snapshot.content.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? []
    const page = lines.slice(offset - 1, offset - 1 + limit)
    return {
      path: snapshot.path,
      revision: snapshot.revision,
      content: page.join(''),
      totalLines: lines.length,
      truncated: page.length < lines.length,
    }
  }
  async function write(tool: 'save' | 'fs.write' | 'fs.writeText', path: unknown, value: unknown) {
    check(typeof path === 'string' && path.startsWith('/'), '需要资产库绝对路径', 'path_invalid')
    const ext = splitLibraryName(path.split('/').at(-1)!).extension
    const format = assetRegistry.getFormatByExtension(ext)?.id
    check(format, '未注册的扩展名', 'unsupported_extension')
    if (!textFormats.includes(format))
      throw new PtcError(
        format.startsWith('font.') || format === 'binary.cube'
          ? 'unsupported_asset_type'
          : 'invalid_content_type',
        '目标格式不接受文本或 JSON',
      )
    check(
      typeof value === 'string' ||
        (tool !== 'fs.writeText' && value && typeof value === 'object' && format === 'text.json'),
      '需要字符串或 JSON 对象或数组',
      'invalid_content_type',
    )
    await refresh()
    const result = await fs.write(path, value)
    if (result.changed)
      changes.push({
        tool,
        paths: [result.path],
        undoable: false,
        summary: (result.action === 'created' ? '新建 ' : '覆盖 ') + result.path,
      })
    const saved = { path: result.path, revision: result.revision }
    if (tool === 'save') return saved
    const text = { ...saved, changed: result.changed }
    return tool === 'fs.writeText'
      ? text
      : {
          ...text,
          byteLength: result.byteLength,
          family: result.format === 'media.svg' ? 'media' : 'text',
          format: result.format,
        }
  }
  type Writer = Awaited<ReturnType<typeof fs.createVideo>>
  const writers = new Map<string, Writer>()
  function changed(
    tool: string,
    summary: string,
    paths: string[],
    undoable = false,
    warning?: string,
  ) {
    changes.push({ tool, summary, paths, undoable, ...(warning && { warning }) })
  }
  function encoded(
    tool: string,
    r: { path: string; format: string; byteLength: number },
  ): Response {
    changed(tool, '新建 ' + r.path, [r.path])
    return {
      value: {
        path: r.path,
        byteLength: r.byteLength,
        format: r.format,
        family: r.format.split('.')[0],
        revision: null,
        changed: true,
      },
    }
  }
  function writable(v: unknown): asserts v is string {
    check(typeof v === 'string' && v.startsWith('/'), '需要工程路径', 'path_invalid')
    const { segments } = parseLibraryPath(v)
    check(segments.length, '禁止修改根目录', 'root_protected')
    check(segments[0]?.toLowerCase() !== '__internal__', '内部文档只读', 'read_only')
  }
  async function invoke(req: Request): Promise<Response> {
    const { name, args, pixels, array, writer } = req
    const [first, second] = args
    if (name === 'media.readVisual')
      return { value: null, pixels: await readVisual(req, fs, context, assertActive) }
    if (name === 'fs.glob') return { value: glob(fs, first, second) }
    if (name === 'fs.stat') return { value: stat(fs, first) }
    if (name === 'fs.grep') return { value: await grep(fs, first, signal, second) }
    if (name === 'fs.readText') return { value: await readText(first, second) }
    if (name === 'fs.readArray') {
      check(typeof first === 'string')
      return { value: null, array: await fs.readArray(first) }
    }
    if (name === 'fs.importAttachment') {
      check(
        typeof first === 'string' &&
          first.trim() &&
          (second === undefined || typeof second === 'string'),
      )
      await refresh()
      const result = await fs.importAttachment(first, second ?? '/')
      changed(name, '导入 ' + result.path, [result.path])
      return { value: { path: result.path } }
    }
    if (writer) {
      const active = writers.get(writer.id)
      if (!active && writer.action === 'abort') return { value: undefined }
      check(name === 'fs.createVideo' && active, '写入器已关闭或不属于本次调用', 'invalid_handle')
      if (writer.action === 'write') {
        check(pixels?.length === 1, '需要完整图像', 'invalid_content_type')
        try {
          await active.write(pixels[0]!)
        } catch (error) {
          writers.delete(writer.id)
          await active.abort()
          throw error
        }
        return { value: undefined }
      }
      writers.delete(writer.id)
      if (writer.action === 'abort') {
        await active.abort()
        return { value: undefined }
      }
      check(writer.action === 'close')
      await refresh()
      return encoded(name, await active.finish())
    }
    if (name === 'fs.move') {
      check(typeof second === 'string')
      const sources = Array.isArray(first) ? first : [first]
      sources.forEach(writable)
      const from = sources.map((p) => resolveLibraryEntry(p).path)
      let moved: { from: string; to: string }[]
      if (Array.isArray(first)) {
        const result = await fs.move(sources, second)
        check('moved' in result && Array.isArray(result.moved))
        moved = result.moved
      } else {
        writable(first)
        writable(second)
        const result = await fs.rename(first, second)
        check('path' in result)
        moved = [{ from: from[0]!, to: String(result.path) }]
      }
      if (moved.some((m) => m.from !== m.to))
        changed(
          name,
          '移动 ' + moved.length + ' 项',
          moved.flatMap((m) => [m.from, m.to]),
          true,
        )
      return { value: moved }
    }
    writable(first)
    if (name === 'fs.write' && (pixels || array)) {
      await refresh()
      return encoded(
        name,
        array ? await fs.writeArray(first, array) : await fs.writeImage(first, pixels![0]!),
      )
    }
    if (name === 'fs.writeText' || name === 'fs.write' || name === 'save')
      return { value: await write(name, first, second) }
    if (name === 'fs.createVideo') {
      record(second, ['width', 'height', 'fps', 'pixelFormat'])
      const { width, height, fps, pixelFormat = 'rgba' } = second
      check(first.toLowerCase().endsWith('.webm'), '视频只支持 .webm', 'unsupported_extension')
      check(pixelFormat === 'rgba' || pixelFormat === 'gray8', 'pixelFormat 仅支持 rgba 或 gray8')
      check(
        typeof width === 'number' && typeof height === 'number' && fps === 30,
        '视频使用 30 fps 和整数尺寸',
      )
      await refresh()
      const id = crypto.randomUUID()
      writers.set(id, await fs.createVideo(first, { width, height, fps, pixelFormat }))
      return { value: null, writerId: id }
    }
    const opts = second === undefined ? {} : second
    if (name === 'fs.mkdir') {
      record(opts, ['parents', 'type'])
      check(
        (opts.type === undefined || opts.type === 'custom-effect') &&
          (opts.parents === undefined || typeof opts.parents === 'boolean'),
      )
      const createdDirectories: string[] = []
      const make = async (path: string) => {
        const result = await fs.mkdir(path, opts.parents === true)
        check('createdDirectories' in result && Array.isArray(result.createdDirectories))
        createdDirectories.push(...result.createdDirectories)
        return String(result.path)
      }
      let path = ''
      try {
        if (opts.type === 'custom-effect') {
          const parent = '/' + parseLibraryPath(first).segments.slice(0, -1).join('/')
          if (opts.parents && parent !== '/') {
            try {
              check(fs.stat(parent).kind === 'directory', '父目录不是目录', 'directory_not_found')
            } catch (e) {
              if (!(e instanceof AssetFileError) || e.code !== 'path_not_found') throw e
              await make(parent)
            }
          }
          path = (await fs.createEffect(first)).path
          createdDirectories.push(path, path + '/shaders')
        } else path = await make(first)
      } finally {
        if (createdDirectories.length)
          changed(name, '新建 ' + (path || createdDirectories.at(-1)), createdDirectories, true)
      }
      return { value: { path, createdDirectories } }
    }
    if (name === 'fs.delete') {
      record(opts, ['dryRun', 'recursive'])
      check(Object.values(opts).every((v) => typeof v === 'boolean'))
      const result = await fs.remove(first, {
        confirm: !opts.dryRun,
        recursive: opts.recursive === true,
      })
      if ('preview' in result && result.preview) {
        const preview = result.preview as {
          timelineRefs: { items: { track: string; start: string; end: string }[]; count: number }
        }
        return {
          value: {
            preview: {
              ...preview,
              timelineRefs: {
                count: preview.timelineRefs.count,
                items: preview.timelineRefs.items.map((r) => ({
                  track: r.track,
                  start: timecodeToFrames(r.start),
                  stop: timecodeToFrames(r.end),
                })),
              },
            },
          },
        }
      }
      check('deleted' in result)
      const { deleted, undoable, removedTimelineClips, warning } = result
      changed(
        name,
        '删除 ' + first,
        [first],
        undoable === true,
        typeof warning === 'string' ? warning : undefined,
      )
      return { value: { deleted, undoable, removedTimelineClips, warning } }
    }
    throw new PtcError('unavailable', '未开放的文件操作')
  }
  return {
    invoke,
    visualFile: fs.visualFile,
    script: fs.script,
    close: fs.close,
    formats: () => fs.available('/'),
  }
}

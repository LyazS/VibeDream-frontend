import type { Handler } from '../sdk/handler'
import { timecodeToFrames } from '@/core/utils/timeUtils'
import { resolveLibraryEntry, parseLibraryPath } from '@/core/asset/files/libraryFileView'
import type { CallContext } from '../runtime/execution'
import type { Response } from '../shared/protocol'
import { fileContext } from './access'
import { grep, glob, stat } from './catalog'
import { assetFiles, AssetFileError } from '@/core/asset/files'
import { textFormats } from '@/core/asset/files/text'
import { assetRegistry } from '@/core/asset/registryInstance'
import { splitLibraryName } from '@/core/directory/libraryName'
import { check, record, PtcError } from '../shared/protocol'

export function scriptFile(ctx: CallContext, path: string) {
  return assetFiles.script(fileContext(ctx), path)
}

type FileContext = ReturnType<typeof fileContext>
async function write(
  fs: FileContext,
  tool: 'fs.write' | 'fs.writeText',
  path: unknown,
  value: unknown,
) {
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
  const result = await assetFiles.write(fs, path, value)
  const text = { path: result.path, revision: result.revision, changed: result.changed }
  return tool === 'fs.writeText'
    ? text
    : {
        ...text,
        byteLength: result.byteLength,
        family: result.format === 'media.svg' ? 'media' : 'text',
        format: result.format,
      }
}
function encoded(r: { path: string; format: string; byteLength: number }): Response {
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

export const importAttachment: Handler = async (ctx, { args: [first, second] }) => {
  const fs = fileContext(ctx)

  check(
    typeof first === 'string' &&
      first.trim() &&
      (second === undefined || typeof second === 'string'),
  )
  await fs.refreshStorage()
  const result = await assetFiles.importAttachment(fs, first, second ?? '/')

  return { value: { path: result.path } }
}

export const move: Handler = async (ctx, { args: [first, second] }) => {
  const fs = fileContext(ctx)

  check(typeof second === 'string')
  const sources = Array.isArray(first) ? first : [first]
  sources.forEach(writable)
  const from = sources.map((p) => resolveLibraryEntry(p).path)
  let moved: { from: string; to: string }[]
  if (Array.isArray(first)) {
    const result = await assetFiles.move(fs, sources, second)
    check('moved' in result && Array.isArray(result.moved))
    moved = result.moved
  } else {
    writable(first)
    writable(second)
    const result = await assetFiles.rename(fs, first, second)
    check('path' in result)
    moved = [{ from: from[0]!, to: String(result.path) }]
  }
  return { value: moved }
}

export const writeFile: Handler = async (ctx, { name, args: [first, second], pixels, array }) => {
  writable(first)
  const fs = fileContext(ctx)
  if (pixels || array) {
    await fs.refreshStorage()
    return encoded(
      array
        ? await assetFiles.writeArray(fs, first, array)
        : await assetFiles.writeImage(fs, first, pixels![0]!),
    )
  }
  check(name === 'fs.write' || name === 'fs.writeText')
  return { value: await write(fs, name, first, second) }
}

export const videoWriter: Handler = async (
  ctx,
  { name, args: [first, second], writer, pixels },
) => {
  const { resources } = ctx.execution
  if (writer) {
    if (writer.action === 'close') {
      // finish 自身在 finally 清理暂存文件。执行权会等发布或回滚结束再交接。
      const active = resources.take('writer', name, writer.id)
      return encoded(await active.finish())
    }
    const active = resources.get('writer', name, writer.id)
    if (writer.action === 'abort') await resources.release('writer', name, writer.id)
    else {
      try {
        await active.write(pixels![0]!)
      } catch (error) {
        await resources.release('writer', name, writer.id)
        throw error
      }
    }
    return { value: undefined }
  }
  writable(first)
  const fs = fileContext(ctx)

  record(second, ['width', 'height', 'fps', 'pixelFormat'])
  const { width, height, fps, pixelFormat = 'rgba' } = second
  check(first.toLowerCase().endsWith('.webm'), '视频只支持 .webm', 'unsupported_extension')
  check(pixelFormat === 'rgba' || pixelFormat === 'gray8', 'pixelFormat 仅支持 rgba 或 gray8')
  check(
    typeof width === 'number' && typeof height === 'number' && fps === 30,
    '视频使用 30 fps 和整数尺寸',
  )
  await fs.refreshStorage()
  const video = await assetFiles.createVideo(fs, first, { width, height, fps, pixelFormat })
  const id = await resources.register('writer', name, video, video.abort, ctx.assertActive)
  return { value: null, writerId: id }
}

export const mkdir: Handler = async (ctx, { args: [first, opts = {}] }) => {
  writable(first)
  const fs = fileContext(ctx)

  record(opts, ['parents', 'type'])
  check(
    (opts.type === undefined || opts.type === 'custom-effect') &&
      (opts.parents === undefined || typeof opts.parents === 'boolean'),
  )
  const createdDirectories: string[] = []
  const make = async (path: string) => {
    const result = await assetFiles.mkdir(fs, path, opts.parents === true)
    check('createdDirectories' in result && Array.isArray(result.createdDirectories))
    createdDirectories.push(...result.createdDirectories)
    return String(result.path)
  }
  let path: string
  if (opts.type === 'custom-effect') {
    const parent = '/' + parseLibraryPath(first).segments.slice(0, -1).join('/')
    if (opts.parents && parent !== '/') {
      try {
        check(
          assetFiles.stat(fs, parent).kind === 'directory',
          '父目录不是目录',
          'directory_not_found',
        )
      } catch (e) {
        if (!(e instanceof AssetFileError) || e.code !== 'path_not_found') throw e
        await make(parent)
      }
    }
    path = (await assetFiles.createEffect(fs, first)).path
    createdDirectories.push(path, path + '/shaders')
  } else path = await make(first)
  return { value: { path, createdDirectories } }
}

export const remove: Handler = async (ctx, { args: [first, opts = {}] }) => {
  writable(first)
  const fs = fileContext(ctx)

  record(opts, ['dryRun', 'recursive'])
  check(Object.values(opts).every((v) => typeof v === 'boolean'))
  const result = await assetFiles.remove(fs, first, {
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
  return { value: { deleted, undoable, removedTimelineClips, warning } }
}

export const globFiles: Handler = async (ctx, { args: [path, opts] }) => ({
  value: await glob(fileContext(ctx), path, ctx.execution.signal, opts),
})
export const statFile: Handler = (ctx, { args: [path] }) => ({
  value: stat(fileContext(ctx), path),
})
export const grepFiles: Handler = async (ctx, { args: [pattern, opts] }) => ({
  value: await grep(fileContext(ctx), pattern, ctx.execution.signal, opts),
})
export const readLines: Handler = async (ctx, { args: [path, opts = {}] }) => {
  check(typeof path === 'string')
  record(opts, ['offset', 'limit'])
  return { value: await assetFiles.readText(fileContext(ctx), path, opts) }
}
export const readArray: Handler = async (ctx, { args: [path] }) => {
  check(typeof path === 'string')
  return { value: null, array: await assetFiles.readArray(fileContext(ctx), path) }
}

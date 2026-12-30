import { isVisionMethod } from '@/core/mediapipe/catalog'
import { VisionCache } from '@/core/mediapipe/cache'
import type { createVisionStreams } from './mediapipe'
import type { SelectionCache, createMaskStreams } from './segmentation'
import { outputImage } from './media'
import type { ToolAttachmentRef } from '../runtime/toolTypes'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { ToolExecutionContext } from '../runtime/toolTypes'
import { createSnapshots } from './editing'
import { asFailure, createFiles } from './files'
import { startPtcProgress } from './progress'
import {
  check,
  sdkHelp,
  type Authorize,
  type HostMethod,
  type Request,
  type Response,
} from './protocol'
import { signatures, type RunOutput } from './sdk.generated'

export type AnalysisCache = SelectionCache & { vision?: VisionCache }

export function createDispatcher(
  context: ToolExecutionContext,
  output: RunOutput,
  snapshots: ReturnType<typeof createSnapshots>,
  allow: Authorize,
  sessionCache?: AnalysisCache,
) {
  const cache = sessionCache ?? {}
  let vision: ReturnType<typeof createVisionStreams> | undefined
  let streams: ReturnType<typeof createMaskStreams> | undefined
  const store = useUnifiedStore()
  const { signal, toolCallId } = context
  const scope = store.captureLibraryContext()
  const authorized: Authorize = (name) =>
    (name !== 'outputImage' || !!context.stageImage) && allow(name)
  let help = sdkHelp(authorized)
  // 子调用串行，文件服务和切分命令会在异步准备完成后再次调用 assertActive。
  let method: HostMethod | undefined
  function assertActive() {
    signal.throwIfAborted()
    try {
      scope.assertActive()
    } catch {
      check(false, '工程实例已变化', 'workspace_changed')
    }
    check(
      context.isCurrent() && store.projectId === context.projectId,
      '工程或会话已变化',
      'workspace_changed',
    )
    if (method)
      check(
        Object.hasOwn(help.pages, method) && allow(method),
        '无权调用该 SDK 操作',
        'unavailable',
      )
  }
  assertActive()
  const attachments: ToolAttachmentRef[] = []
  const files = createFiles(store, context, assertActive, output.changes)
  async function prepare() {
    if (authorized('fs.write') || authorized('fs.createVideo')) {
      const formats = await files.formats()
      assertActive()
      help = sdkHelp(authorized, formats)
    }
    return help
  }
  async function script(path: string) {
    method = 'fs.readText'
    try {
      assertActive()
      return await files.script(path)
    } finally {
      method = undefined
    }
  }
  async function invoke(req: Request, id: string): Promise<Response> {
    const { name, args, refs } = req
    assertActive()
    check(
      Object.hasOwn(signatures, name) && !['outputText', 'help'].includes(name),
      '未开放的 SDK 操作',
      'unavailable',
    )
    const { min, max } = signatures[name]
    if (req.stream)
      check(
        (name === 'ai.segmentPortrait' || name === 'ai.segmentSubject' || isVisionMethod(name)) &&
          !args.length &&
          !req.writer,
      )
    else if (req.writer)
      check(name === 'fs.createVideo' && args.length === (req.writer.action === 'write' ? 1 : 0))
    else check(Array.isArray(args) && args.length >= min && (max === null || args.length <= max))
    const [first, second] = args
    if (name.startsWith('fs.') || name === 'media.readVisual') return files.invoke(req)
    if (isVisionMethod(name)) {
      const { createVisionStreams } = await import('./mediapipe')
      assertActive()
      cache.vision ??= new VisionCache()
      vision ??= createVisionStreams(files.visualFile, context, assertActive, cache.vision)
      const response = await vision.invoke(req)
      assertActive()
      return response
    }
    switch (name) {
      case 'outputImage':
        check(typeof first === 'string' && first.trim(), 'outputImage 需要非空字符串 caption')
        check(second === null && req.pixels?.length === 1, '需要一张图像', 'invalid_handle')
        await outputImage(first, req.pixels[0]!, context, assertActive, output, attachments)
        return { value: undefined }
      case 'clip.get':
        return snapshots.get(store, first, second, assertActive, signal)
      case 'ai.selectSubject': {
        const { selectSubject } = await import('./segmentation')
        assertActive()
        const release = startPtcProgress(toolCallId, { percent: undefined }, signal)
        try {
          return await selectSubject(req, cache, signal, assertActive)
        } finally {
          release()
        }
      }
      case 'ai.segmentPortrait':
      case 'ai.segmentSubject': {
        const { createMaskStreams } = await import('./segmentation')
        assertActive()
        streams ??= createMaskStreams(files.visualFile, context, assertActive)
        return streams.invoke(req)
      }
      case 'ai.trackSubject': {
        const { analyzeSubject } = await import('./tracking')
        assertActive()
        return { value: await analyzeSubject(req, files.visualFile, context, assertActive) }
      }
      case 'ai.detectScenes':
        return snapshots.detect(store, refs[0] ?? 0, signal, id, assertActive)
      default:
        return snapshots.invoke(store, req, assertActive, output.changes, signal)
    }
  }

  async function call(request: Request): Promise<Response> {
    const counts = output.subcalls
    const index = counts.succeeded + counts.failed + 1
    const subcallId = toolCallId + ':' + index
    const release =
      request.name === 'ai.detectScenes' ? startPtcProgress(toolCallId, subcallId) : undefined
    try {
      method = request.name
      const response = await invoke(request, subcallId)
      counts.succeeded++
      return response
    } catch (error) {
      if (request.stream) {
        const group = isVisionMethod(request.name) ? vision : streams
        await group
          ?.close(request.stream.id)
          .catch((cleanupError) => console.warn('关闭分析流失败', cleanupError))
      }
      counts.failed++
      signal.throwIfAborted()
      const failure = asFailure(error)
      if (failure.code === 'workspace_changed' || failure.code === 'cancelled') throw error
      return { error: { ...failure, tool: request.name, subcallId } }
    } finally {
      method = undefined
      release?.()
    }
  }
  async function close() {
    const release = [
      () => {
        if (!sessionCache) cache.engine?.dispose()
      },
      () => vision?.dispose(),
      () => streams?.dispose(),
      () => files.close(),
    ]
    const results = await Promise.allSettled(release.map(async (dispose) => dispose()))
    for (const result of results)
      if (result.status === 'rejected') console.warn('释放脚本资源失败', result.reason)
  }
  return {
    call,
    assertActive,
    script,
    close,
    prepare,
    attachments,
    invalidated: scope.invalidated,
  }
}

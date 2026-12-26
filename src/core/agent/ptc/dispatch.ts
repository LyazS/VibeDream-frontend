import { isVisionMethod } from '@/core/mediapipe/catalog'
import { VisionCache } from '@/core/mediapipe/cache'
import type { createVisionStreams } from './mediapipe'
import type { SelectionCache, createMaskStreams } from './segmentation'
import { show } from './media'
import type { ToolAttachmentRef } from '../runtime/toolTypes'
import { useUnifiedStore } from '@/core/unifiedStore'
import type { ToolExecutionContext } from '../runtime/toolTypes'
import { createSnapshots } from './editing'
import { asFailure, createFiles } from './files'
import { startPtcProgress } from './progress'
import {
  check,
  sdkDocument,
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
  const authorized: Authorize = (name) => (name !== 'show' || !!context.stageImage) && allow(name)
  let help = sdkHelp(authorized)
  // 子调用串行，文件服务和切分命令会在异步准备完成后再次调用 assertActive。
  let method: HostMethod | undefined
  function assertActive() {
    signal.throwIfAborted()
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
  const files = createFiles(store, context, assertActive, output.changes, () => sdkDocument(help))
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
      Object.hasOwn(signatures, name) && !['print', 'help'].includes(name),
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
    if (name.startsWith('fs.') || name === 'save' || name === 'media.readVisual')
      return files.invoke(req)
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
      case 'show':
        check(typeof first === 'string' && first.trim(), 'show 需要非空字符串 caption')
        check(second === null && req.pixels?.length === 1, '需要一张图像', 'invalid_handle')
        await show(first, req.pixels[0]!, context, assertActive, output, attachments)
        return { value: undefined }
      case 'clip.get':
        return snapshots.get(store, first, second)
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
        return snapshots.invoke(store, req, assertActive, output.changes)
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
        await group?.close(request.stream.id)
      }
      counts.failed++
      const failure = asFailure(error)
      if (failure.code === 'workspace_changed' || failure.code === 'cancelled') throw error
      return { error: { ...failure, tool: request.name, subcallId } }
    } finally {
      method = undefined
      release?.()
    }
  }
  async function close() {
    if (!sessionCache) cache.engine?.dispose()
    await vision?.dispose()
    await streams?.dispose()
    await files.close()
  }
  return { call, assertActive, script, close, prepare, attachments }
}

import { abortable } from '@/core/utils/abortable'
import { AgentSessionStore } from '../../runtime/AgentSessionStore'
import { readAgentImageSource } from '../../services/agentImageService'
import type { ToolExecutionContext } from '../../runtime/toolTypes'
import { assetFiles, type FileOperationContext } from '@/core/asset/files'
import { textFormats } from '@/core/asset/files/text'
import { check, PtcError } from '../shared/protocol'
import { readDocument } from './catalog'
import type { CallContext } from '../runtime/execution'

export async function original(context: ToolExecutionContext, id: string, verify: () => void) {
  const { sessionId, userId, projectId } = context
  verify()
  const image = await abortable(
    new AgentSessionStore().readImage({ id: sessionId, userId, projectId }, id, {
      requireUserReference: true,
      signal: context.signal,
    }),
    context.signal,
  )
  verify()
  check(image?.recordKind === 'user_attachment', '当前会话未引用此图片', 'attachment_not_found')
  try {
    const bytes = await readAgentImageSource(image, context.signal)
    verify()
    return new File([bytes], image.original.fileName, { type: image.original.mimeType })
  } catch {
    verify()
    throw new PtcError('content_missing', '用户附件原图已丢失')
  }
}

export function fileContext({ method, execution, assertActive }: CallContext) {
  const { store, workspace, signal, tool } = execution
  let available = 0
  const write =
    method === 'fs.write' ||
    method === 'fs.writeText' ||
    method === 'fs.createVideo' ||
    method === 'fs.delete' ||
    method === 'fs.mkdir' ||
    method === 'fs.move' ||
    method === 'fs.importAttachment'
  const fs = {
    store,
    workspace,
    signal,
    assertActive,
    allow(operation, _path, format, input) {
      if (operation === 'execute') return method === 'fs.readText' && format === 'text.js'
      if (operation === 'attachment') return method === 'fs.importAttachment'
      if (operation === 'write') {
        if (!write) return false
        if (input === 'text' || input === 'json') return !!format && textFormats.includes(format)
        if (input === 'image') return !!format && execution.canEncodeImage(format)
        return true
      }
      if (operation === 'list') return method.startsWith('fs.')
      return operation === 'read'
    },
    original: (id) => original(tool, id, assertActive),
    document: async (path) => readDocument(path),
    memory: () => 640 * 1024 ** 2,
    storage: () => available,
    async refreshStorage() {
      assertActive()
      const estimate = await abortable(Promise.resolve(navigator.storage?.estimate?.()), signal)
      assertActive()
      available = (estimate?.quota ?? Number.MAX_SAFE_INTEGER) - (estimate?.usage ?? 0)
    },
  } satisfies FileOperationContext
  return fs
}

export function visualSource(ctx: CallContext) {
  return (path: string) => assetFiles.visualFile(fileContext(ctx), path)
}

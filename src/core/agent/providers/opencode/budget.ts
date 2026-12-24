import type { OpenCodeBudget, LightCutImageUpload } from '../../services/agentProviderService'
import { buildTextMessages } from '../../prompts/textMessages'
import type { PtcMemory } from '../../ptc/memory'
import type { AgentSessionStore } from '../../runtime/AgentSessionStore'
import { agentTools } from '../../runtime/toolDefinitions'
import type { ResolvedAgentImage } from '../../services/agentImageService'
import { buildModelHistory, describeDoodle, toolImageDescription } from '../../session/modelHistory'
import { isImagePart, MessagePartType, type AgentSession } from '../../types'

export type ModelEntry = { definitions: typeof agentTools; prompt?: string; memory?: PtcMemory }

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
const imageBlock = { type: 'image_url', image_url: { url: 'data:image/webp;base64,' } }

// Count UTF-8 wrappers and serialized function arguments as sent by the Go adapter.
function staticBytes(
  model: string,
  messages: AgentSession['messages'],
  images: Map<string, ResolvedAgentImage>,
  entry?: ModelEntry,
) {
  const history = buildTextMessages(
    buildModelHistory(messages, images, entry?.memory),
    entry?.prompt,
  )
  return bytes({
    model,
    stream: true,
    stream_options: { include_usage: true },
    tools: (entry?.definitions ?? agentTools).map((tool) => ({ type: 'function', function: tool })),
    messages: history.map((m) => {
      if (m.role === 'assistant' || m.role === 'system') {
        const content =
          typeof m.content === 'string' ? m.content : m.content.map((p) => p.text).join('')
        return m.role === 'system'
          ? { role: m.role, content }
          : {
              role: m.role,
              content,
              reasoning_content: m.reasoning_content,
              tool_calls: m.tool_calls?.map((c) => ({
                id: c.id,
                type: 'function',
                function: { name: c.name, arguments: JSON.stringify(c.args) },
              })),
            }
      }
      return {
        role: m.role,
        ...(m.role === 'tool' ? { tool_call_id: m.tool_call_id } : {}),
        content:
          typeof m.content === 'string'
            ? m.content
            : m.content.map((p) => (p.type === 'image' ? imageBlock : p)),
      }
    }),
  })
}

export async function selectImages(
  session: AgentSession,
  store: Pick<AgentSessionStore, 'readImage'>,
  signal: AbortSignal,
  budget: OpenCodeBudget,
  upload: LightCutImageUpload,
  entry?: ModelEntry,
) {
  const { model, max_json_bytes: maxBytes } = budget
  const { max_image_bytes: maxImageBytes } = upload
  const messages = session.messages.map((m) => ({ ...m, parts: m.parts.slice() }))
  let lastUser = -1,
    lastTool = -1
  messages.forEach((m, i) => {
    if (m.role === 'user') lastUser = i
    if (m.role === 'tool') lastTool = i
  })
  let batch = lastTool
  while (batch > lastUser && messages[batch - 1]?.role === 'tool') batch--
  // 同一轮可能追加多条插队消息，前几条的图片也属于本轮输入，不能当作历史图片省略。
  const queuedStart = messages.length - (session.latestModelCall?.queuedInputCount ?? 0)
  const protectedIds = new Set<string>()
  const sizes = new Map<string, number>()
  const images = new Map<string, ResolvedAgentImage>()
  const removable: Array<() => number> = []
  let encoded = 0,
    omitted = 0
  for (const [index, m] of messages.entries()) {
    if (m.role === 'assistant') continue
    for (const [i, p] of m.parts.entries()) {
      if (!isImagePart(p)) continue
      signal.throwIfAborted()
      const id = p.attachmentId
      if (!sizes.has(id)) {
        const record = await store.readImage(session, id)
        const size = record?.recordKind === 'tool_image' ? record.blob.size : record?.encodedBytes
        sizes.set(
          id,
          size && Number.isSafeInteger(size) && size > 0
            ? Math.min(size, maxImageBytes)
            : maxImageBytes,
        )
        if (record) {
          const base = {
            kind: 'image',
            source: 'available',
            url: '',
            upload: { providerId: upload.id, reference: id, expiresAt: '' },
          } as const
          images.set(
            id,
            record.recordKind === 'tool_image'
              ? {
                  ...base,
                  recordKind: record.recordKind,
                  fileName: id,
                  description: record.description,
                }
              : { ...base, recordKind: record.recordKind, fileName: record.original.fileName },
          )
        }
      }
      const keep =
        index >= queuedStart ||
        index === lastUser ||
        (batch > lastUser && index >= batch && index <= lastTool)
      if (keep) protectedIds.add(id)
      const image = images.get(id)
      if (image?.kind !== 'image') continue
      const length = 4 * Math.ceil(sizes.get(id)! / 3)
      encoded += length
      if (!keep)
        removable.push(() => {
          if (p.type === MessagePartType.DOODLE) {
            m.parts[i] = { type: MessagePartType.TEXT, text: describeDoodle(p, 'omitted') }
            return length
          }
          const label =
            image.recordKind === 'tool_image'
              ? m.toolName === 'run_js'
                ? '历史预览图'
                : toolImageDescription(id, image.description)
              : `attachmentId=${encodeURIComponent(id)}, name=${encodeURIComponent(image.fileName)}`
          m.parts[i] = { type: MessagePartType.TEXT, text: `[${label}，本次未附图]` }
          return length
        })
    }
  }
  let total = staticBytes(model, messages, images, entry) + encoded
  for (const remove of removable) {
    if (total <= maxBytes) break
    encoded -= remove()
    omitted++
    // Resolve the exact marker overhead only once the remaining images could fit.
    if (encoded <= maxBytes) total = staticBytes(model, messages, images, entry) + encoded
  }
  if (total > maxBytes)
    throw Object.assign(new Error('AGENT_IMAGE_BUDGET_EXCEEDED'), {
      code: 'AGENT_IMAGE_BUDGET_EXCEEDED',
    })
  return { messages, protectedIds, omitted }
}

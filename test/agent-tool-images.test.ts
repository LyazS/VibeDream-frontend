import { appendLast, seedSession, readSessions } from './helpers/agent-history'
const uploadScope = {
  provider: { id: 'dashscope', route_hash: 'a'.repeat(64) },
  projectId: 'project',
}
/** 覆盖工具观察图的原子存储、归属隔离、上传缓存和单次调用暂存规则。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { indexedDBService } from '@/core/storage/IndexedDBService'
import { AgentSessionStore } from '@/core/agent/runtime/AgentSessionStore'
import { createToolImageStaging } from '@/core/agent/runtime/ToolImageStaging'
import {
  MessagePartType,
  AgentMessageRole,
  emptyAgentDraft,
  type AgentSession,
  type AgentToolImage,
} from '@/core/agent/types'
import {
  prepareAgentImages,
  invalidateAgentImageUploads,
} from '@/core/agent/services/agentImageService'
import * as agentProvider from '@/core/agent/services/agentProviderService'
import { agentImageFixture } from './helpers/agent-files'

vi.mock('@/core/managers/filesystem/fileSystemService', async () => ({
  fileSystemService: (await import('./helpers/agent-files')).agentFileSystem,
}))

const image = (id = 'observation'): AgentToolImage => ({
  recordKind: 'tool_image',
  id,
  userId: 'user',
  projectId: 'project',
  blob: new Blob(['immutable observation bytes'], { type: 'image/webp' }),
  description: '素材 video，at=00:00:01+00，完整画面。',
  mimeType: 'image/webp',
  byteSize: 27,
  width: 200,
  height: 100,
})
function session(): AgentSession {
  return {
    id: 'session',
    userId: 'user',
    projectId: 'project',
    createdAt: '',
    updatedAt: '',
    latestModelCall: null,
    draft: emptyAgentDraft(),
    usageRecords: {},
    messages: [
      {
        id: 'u',
        role: AgentMessageRole.USER,
        created_at: '',
        parts: [{ type: MessagePartType.TEXT, text: 'inspect' }],
      },
      {
        id: 't',
        role: 'tool',
        created_at: '',
        toolCallId: 'c',
        toolName: 'anything',
        parts: [{ type: MessagePartType.IMAGE, attachmentId: 'observation' }],
      },
    ],
  }
}
beforeEach(() => {
  indexedDBService.close()
  vi.stubGlobal('indexedDB', new IDBFactory())
})
afterEach(() => {
  indexedDBService.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('initializes an empty database with final attachment indexes and round trips immutable bytes beside user metadata', async () => {
  const store = new AgentSessionStore(),
    data = session(),
    observed = image()
  observed.byteSize = observed.blob.size
  const original = agentImageFixture('original', 'user', 'project')
  data.messages[0]!.parts.push({ type: MessagePartType.IMAGE, attachmentId: original.id })
  const db = await indexedDBService.openDB()
  const tx = db.transaction('agentAttachments')
  expect(tx.objectStore('agentAttachments').keyPath).toBe('key')
  expect([...tx.objectStore('agentAttachments').indexNames]).toEqual(['owner', 'session'])
  await seedSession(store, data, [original, observed])
  const record = await store.readImage(data, observed.id)
  expect(record?.recordKind).toBe('tool_image')
  if (record?.recordKind !== 'tool_image') throw new Error('missing tool record')
  expect(await record.blob.text()).toBe(await observed.blob.text())
  expect(record.description).toBe(observed.description)
  expect(await store.readImage(data, observed.id, { requireUserReference: true })).toBeUndefined()
  expect((await store.listProjectAttachments('project')).map((r) => r.id)).toEqual(['original'])
  data.messages.push({ id: 'next', role: AgentMessageRole.USER, created_at: '', parts: [] })
  await appendLast(store, data)
  expect((await store.readImage(data, observed.id))?.recordKind).toBe('tool_image')
  for (const changes of [{ id: 'other' }, { userId: 'other' }, { projectId: 'other' }])
    expect(await store.readImage({ ...data, ...changes }, observed.id)).toBeUndefined()
  const removed = await store.delete(data)
  expect(removed).toHaveLength(2)
  expect(await store.readImage(data, observed.id)).toBeUndefined()
})

it('rolls back messages and all new image bytes when an attachment add fails', async () => {
  const store = new AgentSessionStore(),
    before = session()
  before.messages.pop()
  await seedSession(store, before)
  const add = IDBObjectStore.prototype.add
  // 在附件写入时模拟容量耗尽，确认消息与图片处于同一个回滚事务。
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (...args) {
    if (this.name === 'agentAttachments') throw new DOMException('quota', 'QuotaExceededError')
    return add.apply(this, args)
  })
  await expect(appendLast(store, session(), [image()])).rejects.toBeDefined()
  expect((await readSessions(store, 'user', 'project'))[0]!.messages).toEqual(before.messages)
  expect(await store.readImage(before, 'observation')).toBeUndefined()
})

it('rejects unresolvable references, invalid kinds, duplicate IDs, and cross-owner images', async () => {
  const store = new AgentSessionStore(),
    data = session()
  await appendLast(store, { ...data, messages: data.messages.slice(0, 1) })
  await expect(appendLast(store, data)).rejects.toThrow('MISSING_AGENT_ATTACHMENT')
  await expect(appendLast(store, data, [image(), image()])).rejects.toThrow(
    'INVALID_AGENT_ATTACHMENT',
  )
  await expect(appendLast(store, data, [{ ...image(), userId: 'other' }])).rejects.toThrow(
    'INVALID_AGENT_ATTACHMENT_OWNER',
  )
  await expect(appendLast(store, data, [{ ...image(), blob: new Blob([]) }])).rejects.toThrow(
    'INVALID_AGENT_ATTACHMENT',
  )
  await appendLast(store, data, [image()])
  const other = {
    ...data,
    messages: [
      ...data.messages,
      {
        ...data.messages[0]!,
        id: 'another',
        parts: [{ type: MessagePartType.IMAGE as const, attachmentId: 'observation' }],
      },
    ],
  }
  await expect(appendLast(store, other)).rejects.toBeDefined()
  const record = (await store.readImage(data, 'observation'))!
  await indexedDBService.transaction('agentAttachments', 'readwrite', (table) =>
    table.put({ ...record, recordKind: undefined }),
  )
  expect(await store.readImage(data, 'observation')).toBeUndefined()
})

it('rejects a new observation reusing a historical ID without overwriting its Blob', async () => {
  const store = new AgentSessionStore(),
    data = session()
  await seedSession(store, data, [image()])
  const changed = structuredClone(data)
  changed.messages.push({ ...changed.messages[1]!, id: 'another-result', toolCallId: 'new-call' })
  await expect(appendLast(store, changed, [image()])).rejects.toBeDefined()
  expect((await readSessions(store, 'user', 'project'))[0]!.messages).toHaveLength(2)
  const record = await store.readImage(data, 'observation')
  if (record?.recordKind !== 'tool_image') throw new Error('missing observation')
  expect(await record.blob.text()).toBe(await image().blob.text())
})

it('refreshes expired tool uploads using the saved Blob and preserves it on cache changes and upload failure', async () => {
  const store = new AgentSessionStore(),
    data = session(),
    observed = image()
  await seedSession(store, data, [observed])
  const upload = vi.spyOn(agentProvider, 'uploadAgentImage').mockResolvedValue({
    providerId: 'dashscope',
    reference: 'oss://dashscope-instant/test/observation.webp',
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  })
  const resolved = await prepareAgentImages(
    data,
    store,
    uploadScope,
    new AbortController().signal,
    () => true,
  )
  expect(resolved.get(observed.id)).toMatchObject({
    kind: 'image',
    description: observed.description,
  })
  expect(await (upload.mock.calls[0]![0] as Blob).text()).toBe(await observed.blob.text())
  await prepareAgentImages(data, store, uploadScope, new AbortController().signal, () => true)
  expect(upload).toHaveBeenCalledOnce()
  await invalidateAgentImageUploads(data, store, 'dashscope', () => true)
  const record = await store.readImage(data, observed.id)
  expect(record?.providerUploads?.dashscope).toBeUndefined()
  if (record?.recordKind !== 'tool_image') throw new Error('missing Blob')
  expect(await record.blob.text()).toBe(await observed.blob.text())
  upload.mockRejectedValue(new Error('network'))
  await expect(
    prepareAgentImages(data, store, uploadScope, new AbortController().signal, () => true),
  ).rejects.toThrow()
  expect((await store.readImage(data, observed.id))?.recordKind).toBe('tool_image')
})

it('renews DeepSeek tool screenshots after refresh from the saved observation Blob', async () => {
  const store = new AgentSessionStore()
  const data = session()
  const observed = image()
  const scope = { ...uploadScope, provider: { id: 'deepseek', route_hash: 'c'.repeat(64) } }
  const valid = {
    providerId: 'deepseek',
    reference: 'file-api-shot',
    expiresAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
  }
  await seedSession(store, data, [observed])
  const upload = vi.spyOn(agentProvider, 'uploadAgentImage').mockResolvedValue(valid)
  await prepareAgentImages(data, store, scope, new AbortController().signal, () => true)
  const restoredStore = new AgentSessionStore()
  const restored = (await readSessions(restoredStore, 'user', 'project'))[0]!
  await prepareAgentImages(restored, restoredStore, scope, new AbortController().signal, () => true)
  expect(upload).toHaveBeenCalledOnce()
  const record = (await restoredStore.readImage(restored, observed.id))!
  await restoredStore.updateImageUpload(
    record,
    'deepseek',
    { ...valid, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() },
    () => true,
  )
  await prepareAgentImages(restored, restoredStore, scope, new AbortController().signal, () => true)
  expect(upload).toHaveBeenCalledTimes(2)
  expect(await (upload.mock.calls[1]![0] as Blob).text()).toBe(await observed.blob.text())
  expect(restored.messages).toEqual(data.messages)
})

it('uses the DashScope-compatible .jpg suffix for JPEG tool observations', async () => {
  const store = new AgentSessionStore()
  const data = session()
  const observed = {
    ...image(),
    blob: new Blob(['jpeg observation'], { type: 'image/jpeg' }),
    mimeType: 'image/jpeg' as const,
    byteSize: 16,
  }
  await seedSession(store, data, [observed])
  const upload = vi.spyOn(agentProvider, 'uploadAgentImage').mockResolvedValue({
    providerId: 'dashscope',
    reference: 'oss://dashscope-instant/test/observation.jpg',
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  })

  await prepareAgentImages(data, store, uploadScope, new AbortController().signal, () => true)

  expect(upload).toHaveBeenCalledWith(
    expect.any(Blob),
    expect.objectContaining({ fileName: 'observation.jpg', mimeType: 'image/jpeg' }),
    uploadScope,
    expect.any(AbortSignal),
  )
})

it('uploads all historical observations once and does not mutate persistent history', async () => {
  const store = new AgentSessionStore(),
    data = session()
  // 历史消息可以完整保留十六张图，本轮全部上传且不能裁剪持久化消息。
  const observations = Array.from({ length: 16 }, (_, i) => image(`image_${i}`))
  data.messages = observations.map((observed, i) => ({
    ...data.messages[1]!,
    id: `m${i}`,
    toolCallId: `c${i}`,
    parts: [{ type: MessagePartType.IMAGE, attachmentId: observed.id }],
  }))
  await seedSession(store, data, observations)
  const upload = vi.spyOn(agentProvider, 'uploadAgentImage').mockResolvedValue({
    providerId: 'dashscope',
    reference: 'oss://dashscope-instant/test/observation.webp',
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  })
  const resolved = await prepareAgentImages(
    data,
    store,
    uploadScope,
    new AbortController().signal,
    () => true,
  )
  expect(upload).toHaveBeenCalledTimes(16)
  expect(resolved.get('image_0')).toMatchObject({ kind: 'image' })
  expect(resolved.get('image_15')).toMatchObject({ kind: 'image' })
  expect((await readSessions(store, 'user', 'project'))[0]!.messages).toHaveLength(16)
  expect(await store.readImage(data, 'image_0')).toBeDefined()
})

it('only takes ordered images from its own live invocation and discards late results', () => {
  const controller = new AbortController()
  const staging = createToolImageStaging({
    userId: 'user',
    projectId: 'project',
    signal: controller.signal,
    isCurrent: () => true,
  })
  const first = staging.stageImage(image()),
    second = staging.stageImage(image())
  expect(() => staging.take({ success: true, output: '', attachIds: [second, first] })).toThrow(
    'INVALID_TOOL_IMAGE_REFERENCES',
  )
  expect(() => staging.take({ success: true, output: '', attachIds: [first, first] })).toThrow(
    'INVALID_TOOL_IMAGE_REFERENCES',
  )
  expect(() =>
    staging.take({
      success: true,
      output: '',
      attachIds: [{ type: 'image', image: { id: 'foreign' } }],
    }),
  ).toThrow()
  expect(
    staging.take({ success: true, output: '', attachIds: [first, second] }).map((r) => r.id),
  ).toEqual([first.image.id, second.image.id])
  expect(() => staging.stageImage(image())).toThrow('TOOL_CONTEXT_EXPIRED')
  const late = createToolImageStaging({
    userId: 'user',
    projectId: 'project',
    signal: controller.signal,
    isCurrent: () => true,
  })
  late.stageImage(image())
  controller.abort()
  expect(() => late.take({ success: true, output: '' })).toThrow()
  late.dispose()
})

it('persists a frozen observation and requires its successful tool message to reference the same ID', async () => {
  const store = new AgentSessionStore()
  const data = session()
  const staging = createToolImageStaging({
    userId: data.userId,
    projectId: data.projectId,
    signal: new AbortController().signal,
    isCurrent: () => true,
  })
  const input = image()
  input.observation = {
    kind: 'single',
    version: 'v1',
    source: { kind: 'timeline', projectId: 'project' },
    frame: { width: 4000, height: 2000, frame: 105, at: '00:00:03+15' },
    box: [2400, 850, 2600, 950],
    point: [2505, 897],
    shape: 'circle',
    color: 'cyan',
  }
  const ref = staging.stageImage(input)
  input.observation.point![0] = 2510
  input.observation.color = 'red'
  const images = staging.take({ success: true, output: '', attachIds: [ref] })
  const id = ref.image.id
  const read = () => store.readImage(data, id, { requireToolReference: true })
  expect(await read()).toBeUndefined()
  const message = data.messages[1]!
  message.toolSuccess = true
  message.toolName = 'mark_point'
  message.parts = [{ type: MessagePartType.IMAGE, attachmentId: id }]
  await seedSession(store, data, images)
  const record = await read()
  expect(record).toMatchObject({
    messageId: message.id,
    observation: { point: [2505, 897], shape: 'circle', color: 'cyan' },
  })
  for (const other of [{ id: 'other' }, { userId: 'other' }, { projectId: 'other' }])
    expect(
      await store.readImage({ ...data, ...other }, id, { requireToolReference: true }),
    ).toBeUndefined()
  for (const edit of [{ role: 'user' }, { toolSuccess: false }, { parts: [] }]) {
    await indexedDBService.transaction('agentMessages', 'readwrite', (table) =>
      table.put({ ...message, sessionKey: record!.sessionKey, parentId: 'u', ...edit }),
    )
    expect(await read()).toBeUndefined()
    expect(await store.readImage(data, id)).toBeDefined()
  }
})

it.each([true, false])('permits ten ordered run_js previews with success=%s', (success) => {
  const scope = {
    userId: 'user',
    projectId: 'project',
    signal: new AbortController().signal,
    isCurrent: () => true,
  }
  const legacy = createToolImageStaging(scope, 'view_image')
  for (let i = 0; i < 9; i++) legacy.stageImage(image())
  expect(() => legacy.stageImage(image())).toThrow('INVALID_TOOL_IMAGE')
  legacy.dispose()
  const ptc = createToolImageStaging(scope, 'run_js')
  const attachIds = Array.from({ length: 10 }, () => ptc.stageImage(image()))
  expect(() => ptc.take({ success, output: '', attachIds: [...attachIds].reverse() })).toThrow(
    'INVALID_TOOL_IMAGE_REFERENCES',
  )
  expect(ptc.take({ success, output: '', attachIds }).map((x) => x.id)).toEqual(
    attachIds.map((x) => x.image.id),
  )
})

it('resolves a committed failed script preview after reloading the session', async () => {
  const data = session()
  const message = data.messages[1]!
  message.toolName = 'run_js'
  message.toolSuccess = false
  const observed = image()
  observed.description = '原始画面'
  observed.byteSize = observed.blob.size
  await seedSession(new AgentSessionStore(), data, [observed])
  const store = new AgentSessionStore()
  expect(await store.readImage(data, observed.id, { requireToolReference: true })).toMatchObject({
    description: '原始画面',
    messageId: message.id,
  })
  expect(await store.readImage(data, observed.id, { requireUserReference: true })).toBeUndefined()
})

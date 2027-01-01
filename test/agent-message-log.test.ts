import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IDBFactory, IDBIndex, IDBObjectStore } from 'fake-indexeddb'
import { indexedDBService } from '../src/core/storage/IndexedDBService'
import { AgentSessionStore } from '../src/core/agent/runtime/AgentSessionStore'
import { AgentMessageRole, MessagePartType, type AgentMessage } from '../src/core/agent/types'
import { agentImageFixture } from './helpers/agent-files'

const session = { id: 'chat', userId: 'u1', projectId: 'p1', createdAt: 'a', updatedAt: 'b' }
let sessionKey: string
function message(id: string, text = id): AgentMessage {
  return {
    id,
    role: AgentMessageRole.USER,
    created_at: 'a',
    parts: [{ type: MessagePartType.TEXT, text }],
  }
}
let sessionStore: AgentSessionStore
beforeEach(async () => {
  indexedDBService.close()
  vi.stubGlobal('indexedDB', new IDBFactory())
  sessionStore = new AgentSessionStore()
  sessionKey = JSON.stringify([sessionStore.owner(session.userId, session.projectId), session.id])
  await sessionStore.append({ session, parentId: null, message: message('z', '长'.repeat(500)) })
})
afterEach(() => {
  indexedDBService.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('appends one new node without reading or rewriting its parent, then lists only headers', async () => {
  const get = vi.spyOn(IDBObjectStore.prototype, 'get')
  const add = vi.spyOn(IDBObjectStore.prototype, 'add')
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  const all = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  const indexed = vi.spyOn(IDBIndex.prototype, 'getAll')
  const next = message('a')
  await sessionStore.append({ session, parentId: 'z', message: next })
  expect(get.mock.contexts.map((store) => store.name)).toEqual(['agentSessions'])
  expect(add.mock.contexts.map((store) => store.name)).toEqual(['agentMessages'])
  expect(add).toHaveBeenCalledWith({ ...next, sessionKey, parentId: 'z' })
  expect(put.mock.contexts.map((store) => store.name)).toEqual(['agentSessions'])
  const header = { ...session, leafId: 'a', preview: '长'.repeat(120) }
  expect(put.mock.calls[0]![0].data).toEqual(header)
  expect(indexed).not.toHaveBeenCalled()
  expect(await sessionStore.list('u1', 'p1')).toEqual([header])
  expect(indexed.mock.contexts.map((index) => index.objectStore.name)).toEqual(['agentSessions'])
  expect(all).not.toHaveBeenCalled()
  expect(await sessionStore.loadMessages(session)).toEqual([message('z', '长'.repeat(500)), next])
})

it('isolates earlier chats and attachments without migrating or overwriting them', async () => {
  const previousStore = new AgentSessionStore()
  vi.spyOn(previousStore, 'owner').mockReturnValue(
    JSON.stringify([session.userId, session.projectId]),
  )
  const past = { ...session, id: 'prior' }
  const image = agentImageFixture('original')
  const old: AgentMessage = {
    ...message('old'),
    parts: [{ type: MessagePartType.IMAGE, attachmentId: image.id }],
  }
  await previousStore.append({ session: past, message: old, parentId: null, images: [image] })
  indexedDBService.close()

  const active = new AgentSessionStore()
  expect((await active.list(session.userId, session.projectId)).map((row) => row.id)).toEqual([
    session.id,
  ])
  await expect(active.loadMessages(past)).rejects.toThrow('AGENT_SESSION_NOT_FOUND')
  expect(await active.readImage(past, image.id)).toBeUndefined()

  await active.append({ session: past, parentId: null, message: message('fresh') })
  expect(await active.loadMessages(past)).toEqual([message('fresh')])
  await active.delete(past)
  expect(await previousStore.loadMessages(past)).toEqual([old])
  expect(await previousStore.readImage(past, image.id)).toMatchObject({ messageId: 'old' })
})

it('allows exactly one of two tabs to advance the same leaf', async () => {
  const results = await Promise.allSettled(
    [sessionStore, new AgentSessionStore()].map((writer, i) =>
      writer.append({ session, parentId: 'z', message: message(String(i)) }),
    ),
  )
  const winner = results.findIndex((result) => result.status === 'fulfilled')
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
  expect(results[1 - winner]).toMatchObject({
    status: 'rejected',
    reason: { message: 'AGENT_SESSION_CONFLICT' },
  })
  expect((await sessionStore.loadMessages(session)).map((row) => row.id)).toEqual([
    'z',
    String(winner),
  ])
  expect(
    await indexedDBService.transaction('agentMessages', 'readonly', (table) => table.count()),
  ).toBe(2)
})

it('rolls back all rows on duplicate message or attachment IDs and still accepts the next append', async () => {
  const image = agentImageFixture('image')
  const withImage = (id: string): AgentMessage => ({
    ...message(id),
    parts: [{ type: MessagePartType.IMAGE, attachmentId: image.id }],
  })
  await expect(
    sessionStore.append({ session, parentId: 'z', message: withImage('z'), images: [image] }),
  ).rejects.toMatchObject({ name: 'ConstraintError' })
  expect(await sessionStore.readImage(session, image.id)).toBeUndefined()
  await sessionStore.append({ session, parentId: 'z', message: withImage('a'), images: [image] })
  await expect(
    sessionStore.append({ session, parentId: 'a', message: withImage('b'), images: [image] }),
  ).rejects.toMatchObject({ name: 'ConstraintError' })
  expect(await sessionStore.readImage(session, image.id)).toMatchObject({ messageId: 'a' })
  await sessionStore.append({ session, parentId: 'a', message: message('b') })
  expect((await sessionStore.loadMessages(session)).map((row) => row.id)).toEqual(['z', 'a', 'b'])
})

it('follows only the active path and deletes all branches without touching a different session', async () => {
  await sessionStore.append({ session, parentId: 'z', message: message('a') })
  await indexedDBService.transaction('agentMessages', 'readwrite', (table) =>
    table.add({ ...message('side'), sessionKey, parentId: 'z' }),
  )
  const other = { ...session, id: 'other' }
  await sessionStore.append({ session: other, parentId: null, message: message('z') })
  expect((await sessionStore.loadMessages(session)).map((row) => row.id)).toEqual(['z', 'a'])
  await sessionStore.delete(session)
  await expect(sessionStore.loadMessages(session)).rejects.toThrow('AGENT_SESSION_NOT_FOUND')
  expect(
    await indexedDBService.transaction('agentMessages', 'readonly', (table) => table.count()),
  ).toBe(1)
  expect(await sessionStore.loadMessages(other)).toEqual([message('z')])
})

it.each(['missing', 'z'])('rejects a missing or circular parent (%s)', async (parentId) => {
  await indexedDBService.transaction('agentMessages', 'readwrite', (table) =>
    table.put({ ...message('z'), sessionKey, parentId }),
  )
  await expect(sessionStore.loadMessages(session)).rejects.toThrow('INVALID_AGENT_MESSAGE_PATH')
})

it.each(['queue', 'open'])(
  'cancels a tool result waiting on %s without bypassing a previous writer',
  async (stage) => {
    const hold = Promise.withResolvers<void>(),
      entered = Promise.withResolvers<void>()
    const controller = new AbortController()
    const open = indexedDBService.openDB.bind(indexedDBService)
    const db = vi.spyOn(indexedDBService, 'openDB').mockImplementationOnce(async () => {
      entered.resolve()
      await hold.promise
      return open()
    })
    const blocker =
      stage === 'queue'
        ? sessionStore.append({ session, parentId: 'z', message: message('holder') })
        : undefined
    const task = sessionStore.append(
      {
        session,
        parentId: 'z',
        message: {
          ...message('tool'),
          role: AgentMessageRole.TOOL,
          toolName: 'run_js',
          toolCallId: 't',
        },
      },
      controller.signal,
    )
    try {
      await entered.promise
      controller.abort()
      await expect(task).rejects.toBe(controller.signal.reason)
      const next = sessionStore.append({
        session,
        parentId: blocker ? 'holder' : 'z',
        message: message('next'),
      })
      if (blocker) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(db).toHaveBeenCalledOnce()
      }
      hold.resolve()
      await blocker
      await next
      expect(db).toHaveBeenCalledTimes(2)
      expect((await sessionStore.loadMessages(session)).map((row) => row.id)).toEqual(
        blocker ? ['z', 'holder', 'next'] : ['z', 'next'],
      )
    } finally {
      hold.resolve()
    }
  },
)

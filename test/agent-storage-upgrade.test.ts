import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { indexedDBService } from '../src/core/storage/IndexedDBService'
import { AgentSessionStore } from '../src/core/agent/runtime/AgentSessionStore'
import { AgentMessageRole, MessagePartType, type AgentMessage } from '../src/core/agent/types'

const session = { id: 'new', userId: 'user', projectId: 'project', createdAt: 'a', updatedAt: 'b' }
const first: AgentMessage = {
  id: 'z',
  role: AgentMessageRole.USER,
  created_at: 'a',
  parts: [{ type: MessagePartType.TEXT, text: 'hello' }],
}

beforeEach(() => {
  indexedDBService.close()
  vi.stubGlobal('indexedDB', new IDBFactory())
})

afterEach(() => {
  indexedDBService.close()
  vi.unstubAllGlobals()
})

it('creates the message log and attachment indexes in an empty database', async () => {
  const db = await indexedDBService.openDB()
  expect(db.version).toBe(11)
  expect(db.objectStoreNames.contains('linkedMediaHandles')).toBe(true)
  expect(db.objectStoreNames.contains('workspaceIdentities')).toBe(true)
  const messages = db.transaction('agentMessages').objectStore('agentMessages')
  expect(messages.keyPath).toEqual(['sessionKey', 'id'])
  expect(messages.index('session').keyPath).toBe('sessionKey')
  const table = db.transaction('agentAttachments').objectStore('agentAttachments')
  expect(table.keyPath).toBe('key')
  expect(table.index('owner').keyPath).toBe('owner')
  expect(table.index('session').keyPath).toBe('sessionKey')
})

it.each([3, 4, 5, 6, 9, 10])(
  'starts with empty Agent history on v%s upgrade and preserves project data',
  async (version) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('VideoEditorDB', version)
      request.onerror = () => reject(request.error)
      request.onupgradeneeded = () => {
        const db = request.result
        db.createObjectStore('handles').put('original handle', 'project')
        db.createObjectStore('projectCache').put('original project', 'project')
        const owner = JSON.stringify(['user', 'project'])
        const sessionKey = JSON.stringify([owner, session.id])
        db.createObjectStore('agentSessions', { keyPath: 'key' }).add({
          key: sessionKey,
          owner,
          sessionKey,
          data: { ...session, messages: [first] },
        })
        if (version < 6) {
          db.createObjectStore(version === 3 ? 'agentTurns' : 'agentModelCalls')
          db.createObjectStore('agentTools')
        }
        if (version >= 9) {
          db.createObjectStore('agentAttachments', { keyPath: 'key' }).add({
            key: JSON.stringify([sessionKey, 'image']),
            owner,
            sessionKey,
            id: 'image',
          })
        }
      }
      request.onsuccess = () => {
        request.result.close()
        resolve()
      }
    })

    const db = await indexedDBService.openDB()
    expect(db.version).toBe(11)
    for (const name of ['agentTurns', 'agentModelCalls', 'agentTools'])
      expect(db.objectStoreNames.contains(name)).toBe(false)
    for (const name of ['agentSessions', 'agentMessages', 'agentAttachments'])
      expect(await indexedDBService.transaction(name, 'readonly', (table) => table.count())).toBe(0)
    expect(
      await indexedDBService.transaction('handles', 'readonly', (table) => table.get('project')),
    ).toBe('original handle')
    expect(
      await indexedDBService.transaction('projectCache', 'readonly', (table) =>
        table.get('project'),
      ),
    ).toBe('original project')

    // 只有升级时重建，正常重开后新写入的消息必须保留。
    const sessionStore = new AgentSessionStore()
    await sessionStore.append({ session, message: first, parentId: null })
    indexedDBService.close()
    expect(await sessionStore.list('user', 'project')).toEqual([
      { ...session, leafId: first.id, preview: 'hello' },
    ])
    expect(await sessionStore.loadMessages(session)).toEqual([first])
    expect(await sessionStore.list('other', 'project')).toEqual([])
  },
)

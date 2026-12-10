import { afterEach, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { indexedDBService } from '../src/core/storage/IndexedDBService'
import { AgentSessionStore } from '../src/core/agent/runtime/AgentSessionStore'
import type { AgentSession } from '../src/core/agent/types'

afterEach(() => {
  indexedDBService.close()
  vi.unstubAllGlobals()
})

it('rebuilds v9 session tables when upgrading to the account/project partition', async () => {
  indexedDBService.close()
  vi.stubGlobal('indexedDB', new IDBFactory())
  const store = new AgentSessionStore()
  // v9 的分区键还带工具契约版本，升级后已不可读，因此新版本直接清空两张会话表。
  const owner = JSON.stringify(['user', 'project', 'editor-tools-v5'])
  const sessionKey = JSON.stringify([owner, 'old'])
  const old = { key: sessionKey, owner, sessionKey, data: { id: 'old', messages: [] } }
  const attachment = { key: JSON.stringify([sessionKey, 'image']), owner, sessionKey, id: 'image' }
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('VideoEditorDB', 9)
    request.onerror = () => reject(request.error)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('handles').put('original handle', 'project')
      for (const name of ['agentSessions', 'agentAttachments']) {
        const table = db.createObjectStore(name, { keyPath: 'key' })
        table.createIndex('owner', 'owner')
        table.createIndex('session', 'sessionKey')
      }
      // 版本升级期间只能复用当前 versionchange 事务，不能另开新事务。
      request.transaction!.objectStore('agentSessions').put(old)
      request.transaction!.objectStore('agentAttachments').put(attachment)
    }
    request.onsuccess = () => {
      request.result.close()
      resolve()
    }
  })

  const db = await indexedDBService.openDB()
  expect(db.version).toBe(10)
  expect(
    await indexedDBService.transaction('agentSessions', 'readonly', (table) => table.getAll()),
  ).toEqual([])
  expect(
    await indexedDBService.transaction('agentAttachments', 'readonly', (table) => table.getAll()),
  ).toEqual([])
  expect(
    await indexedDBService.transaction('handles', 'readonly', (table) => table.get('project')),
  ).toBe('original handle')

  expect(store.owner('user', 'project')).toBe(JSON.stringify(['user', 'project']))
  const session: AgentSession = {
    id: 'new',
    userId: 'user',
    projectId: 'project',
    createdAt: '',
    updatedAt: '',
    messages: [],
    latestModelCall: null,
    usageRecords: {},
    toolExecutions: {},
  }
  await store.save(session)
  expect(await store.load('user', 'project')).toEqual([session])
  expect(await store.load('other', 'project')).toEqual([])
})

it('initializes the final attachment table directly in an empty database', async () => {
  indexedDBService.close()
  vi.stubGlobal('indexedDB', new IDBFactory())
  const db = await indexedDBService.openDB()
  expect(db.version).toBe(10)
  expect(db.objectStoreNames.contains('linkedMediaHandles')).toBe(true)
  expect(db.objectStoreNames.contains('workspaceIdentities')).toBe(true)
  expect(db.objectStoreNames.contains('agentAttachments')).toBe(true)
  const table = db.transaction('agentAttachments').objectStore('agentAttachments')
  expect(table.keyPath).toBe('key')
  expect(table.index('owner').keyPath).toBe('owner')
  expect(table.index('session').keyPath).toBe('sessionKey')
  expect(
    await indexedDBService.transaction('agentAttachments', 'readonly', (store) => store.getAll()),
  ).toEqual([])
})

it('rebuilds pre-v10 chat history while adding the image table', async () => {
  indexedDBService.close()
  vi.stubGlobal('indexedDB', new IDBFactory())
  const record = {
    key: 'text-session',
    owner: 'owner',
    sessionKey: 'text-session',
    data: { messages: [{ role: 'user', content: 'keep me' }] },
  }
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('VideoEditorDB', 6)
    request.onerror = () => reject(request.error)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('agentSessions', { keyPath: 'key' })
      store.createIndex('owner', 'owner')
      store.createIndex('session', 'sessionKey')
      store.put(record)
    }
    request.onsuccess = () => {
      request.result.close()
      resolve()
    }
  })
  const db = await indexedDBService.openDB()
  expect(db.objectStoreNames.contains('agentAttachments')).toBe(true)
  expect(
    await indexedDBService.transaction('agentSessions', 'readonly', (store) =>
      store.get('text-session'),
    ),
  ).toBeUndefined()
})

it.each([3, 4, 5])(
  'clears v%s chat history stores while preserving handles',
  async (version) => {
    indexedDBService.close()
    vi.stubGlobal('indexedDB', new IDBFactory())
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('VideoEditorDB', version)
      request.onerror = () => reject(request.error)
      request.onupgradeneeded = () => {
        const db = request.result
        db.createObjectStore('handles').put('original handle', 'project')
        db.createObjectStore('projectCache').put('original project', 'project')
        for (const name of [
          'agentSessions',
          version === 3 ? 'agentTurns' : 'agentModelCalls',
          'agentTools',
        ]) {
          const store = db.createObjectStore(name, { keyPath: 'key' })
          store.createIndex('owner', 'owner')
          store.createIndex('session', 'sessionKey')
          store.put({ key: 'old-record', owner: 'owner', sessionKey: 'session', data: 'old' })
        }
      }
      request.onsuccess = () => {
        request.result.close()
        resolve()
      }
    })

    const db = await indexedDBService.openDB()
    expect(db.version).toBe(10)
    for (const name of ['agentTurns', 'agentModelCalls', 'agentTools'])
      expect(db.objectStoreNames.contains(name)).toBe(false)
    expect(
      await indexedDBService.transaction('agentSessions', 'readonly', (store) => store.getAll()),
    ).toEqual([])
    expect(
      await indexedDBService.transaction('handles', 'readonly', (store) => store.get('project')),
    ).toBe('original handle')
    expect(
      await indexedDBService.transaction('projectCache', 'readonly', (store) =>
        store.get('project'),
      ),
    ).toBe('original project')

    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('agentSessions', 'readwrite')
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.objectStore('agentSessions').put({ key: 'new-chat', data: 'new history' })
    })
    indexedDBService.close()
    await indexedDBService.openDB()
    expect(
      await indexedDBService.transaction('agentSessions', 'readonly', (store) =>
        store.get('new-chat'),
      ),
    ).toEqual({ key: 'new-chat', data: 'new history' })
  },
)

import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileSystemAccessAdapter } from '@/core/filesystem/adapters/FileSystemAccessAdapter'
import { OPFSAdapter } from '@/core/filesystem/adapters/OPFSAdapter'
import { FileSystemService } from '@/core/filesystem/core/FileSystemService'
import { MemoryDirectory, MemoryFile } from './helpers/opfs'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe.each(['OPFS', 'FileSystemAccess'])('project streams on %s', (mode) => {
  async function workspace() {
    const root = new MemoryDirectory()
    vi.stubGlobal('window', { showDirectoryPicker: vi.fn(), FileSystemDirectoryHandle: vi.fn() })
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('FileSystemFileHandle', { prototype: { createWritable: vi.fn() } })
    vi.stubGlobal('navigator', {
      storage: { getDirectory: async () => root },
      locks: {
        request: (_key: string, _options: unknown, run: (lock: object) => Promise<void>) => run({}),
      },
    })
    const adapter =
      mode === 'OPFS'
        ? new OPFSAdapter({ workspaceId: 'test' })
        : Object.assign(new FileSystemAccessAdapter(), {
            workspaceHandle: root,
            workspaceKey: 'disk:test',
          })
    const fs = new FileSystemService(adapter)
    await fs.createDirectory('projects/p1')
    return fs
  }

  it.each([false, true])(
    'only cleans its own failed Meta creation (replaced: %s)',
    async (replaced) => {
      const fs = await workspace()
      const path = 'projects/p1/assets/source.meta'
      await fs.createDirectory('projects/p1/assets')
      const open = MemoryDirectory.prototype.getFileHandle
      const replacement = Object.assign(new MemoryFile('source.meta'), {
        isSameEntry: async () => false,
      })
      vi.spyOn(MemoryDirectory.prototype, 'getFileHandle').mockImplementation(async function (
        this: MemoryDirectory,
        name,
        options,
      ) {
        const file = await open.call(this, name, options)
        if (name === replacement.name && options?.create && replaced)
          this.children.set(name, replacement)
        return file
      })
      vi.spyOn(MemoryFile.prototype, 'createWritable').mockRejectedValueOnce(Error('open failed'))
      await expect(
        fs.commitLinkedMediaMeta(path, '{}', { workspaceKey: fs.workspaceKey }, 'create'),
      ).rejects.toThrow()
      expect(await fs.fileExists(path)).toBe(replaced)
    },
  )

  it('aborts a queued stream if the workspace changes before close', async () => {
    const fs = await workspace()
    const context = { projectId: 'p1', workspaceKey: fs.workspaceKey, assertActive: vi.fn() }
    const path = 'projects/p1/temp'
    await fs.writeFile(path, 'original')
    await expect(
      fs.writeStream(
        path,
        async (write) => {
          await write(0, new Uint8Array([1]))
          context.assertActive.mockImplementation(() => {
            throw Error('切换')
          })
        },
        context,
      ),
    ).rejects.toThrow('切换')
    expect(await fs.readFile(path)).toBe('original')
  })

  it.each(['overwrite', 'delete'] as const)(
    'skips a cancelled queued %s without releasing the holder',
    async (op) => {
      const fs = await workspace()
      const path = 'projects/p1/item'
      await fs.writeFile(path, 'original')
      const entered = Promise.withResolvers<void>(),
        gate = Promise.withResolvers<void>()
      const options = { workspaceKey: fs.workspaceKey }
      const holder = fs.writeStream(
        'projects/p1/holder',
        async () => {
          entered.resolve()
          await gate.promise
        },
        options,
      )
      await entered.promise
      const controller = new AbortController()
      const guard = { ...options, signal: controller.signal }
      const third = vi.fn(async () => {})
      try {
        const pending =
          op === 'delete' ? fs.deleteFile(path, guard) : fs.writeFile(path, 'changed', guard)
        controller.abort()
        await expect(pending).rejects.toBe(controller.signal.reason)
        const next = fs.writeStream('projects/p1/next', third, options)
        await Promise.resolve()
        expect(third).not.toHaveBeenCalled()
        gate.resolve()
        await next
        expect(third).toHaveBeenCalledOnce()
        expect(await fs.readFile(path)).toBe('original')
      } finally {
        gate.resolve()
        await holder
      }
    },
  )

  it.each(['created', 'written', 'closing', 'removing', 'closeFailure', 'removeFailure'] as const)(
    'observes the native commit boundary at %s',
    async (phase) => {
      const fs = await workspace()
      const path = 'projects/p1/boundary'
      const controller = new AbortController()
      const guard = { workspaceKey: fs.workspaceKey, signal: controller.signal }
      if (phase !== 'created') await fs.writeFile(path, 'old')
      const entered = Promise.withResolvers<void>(),
        gate = Promise.withResolvers<void>()
      const pause = () => {
        entered.resolve()
        return gate.promise
      }
      const open = MemoryDirectory.prototype.getFileHandle
      vi.spyOn(MemoryDirectory.prototype, 'getFileHandle').mockImplementation(async function (
        this: MemoryDirectory,
        name,
        options,
      ) {
        const file = await open.call(this, name, options)
        if (phase === 'created' && options?.create) await pause()
        return file
      })
      const remove = MemoryDirectory.prototype.removeEntry
      vi.spyOn(MemoryDirectory.prototype, 'removeEntry').mockImplementation(async function (
        this: MemoryDirectory,
        name,
        options,
      ) {
        if (phase === 'removing' || phase === 'removeFailure') await pause()
        if (phase === 'removeFailure') throw Error('late remove failure')
        return remove.call(this, name, options)
      })
      const abort = vi.fn(async () => {})
      const create = MemoryFile.prototype.createWritable
      vi.spyOn(MemoryFile.prototype, 'createWritable').mockImplementation(async function (
        this: MemoryFile,
      ) {
        const original = await create.call(this)
        if (this.name !== 'boundary') return original
        return {
          abort,
          write: async (value) => {
            await original.write(value)
            if (phase === 'written') await pause()
          },
          close: async () => {
            if (phase === 'closing' || phase === 'closeFailure') await pause()
            if (phase === 'closeFailure') throw Error('late close failure')
            await original.close()
          },
        }
      })
      const pending =
        phase === 'removing' || phase === 'removeFailure'
          ? fs.deleteFile(path, guard)
          : fs.writeFile(path, 'new', guard)
      try {
        await entered.promise
        controller.abort()
        expect(abort).toHaveBeenCalledTimes(phase === 'written' ? 1 : 0)
        const next = vi.fn(async () => {})
        const third = fs.writeStream('projects/p1/following', next, {
          workspaceKey: fs.workspaceKey,
        })
        await Promise.resolve()
        expect(next).not.toHaveBeenCalled()
        gate.resolve()
        if (
          phase === 'created' ||
          phase === 'written' ||
          phase === 'closeFailure' ||
          phase === 'removeFailure'
        )
          await expect(pending).rejects.toBe(controller.signal.reason)
        else await pending
        await third
        expect(abort).toHaveBeenCalledTimes(phase === 'written' || phase === 'closeFailure' ? 1 : 0)
        if (phase === 'created' || phase === 'removing')
          expect(await fs.fileExists(path)).toBe(false)
        else expect(await fs.readFile(path)).toBe(phase === 'closing' ? 'new' : 'old')
      } finally {
        gate.resolve()
      }
    },
  )
})

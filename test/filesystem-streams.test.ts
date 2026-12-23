import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileSystemAccessAdapter } from '@/core/filesystem/adapters/FileSystemAccessAdapter'
import { OPFSAdapter } from '@/core/filesystem/adapters/OPFSAdapter'
import { FileSystemService } from '@/core/filesystem/core/FileSystemService'
import { MemoryDirectory } from './helpers/opfs'

afterEach(() => {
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
})

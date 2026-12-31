import { abortable } from '@/core/utils/abortable'
import { enqueueStorageOperation } from '@/core/storage/withStorageLock'
import { writeFileInDirectory } from './writeFile'
import type { MutationGuard } from '../interfaces/IFileSystemAdapter'
import type { StreamProducer } from '../interfaces/IFileSystemAdapter'
import type { FileSystemEntry, IFileSystemAdapter, PermissionCheckResult } from '../interfaces'
import type { WorkspaceInfo } from '../core/types'
import { ErrorCode } from '../errors/ErrorCodes'
import { FileSystemError, fileSystemFailure } from '../errors/FileSystemError'

export interface OPFSAdapterOptions {
  workspaceId: string
}

/** 基于浏览器私有文件系统的工作空间。实例创建后固定命名空间，不申请目录授权。 */
export class OPFSAdapter implements IFileSystemAdapter {
  private readonly workspaceId: string
  private rootPromise?: Promise<FileSystemDirectoryHandle>
  private mutations: Promise<void> = Promise.resolve()
  private hasAccess = false

  constructor({ workspaceId }: OPFSAdapterOptions) {
    if (typeof workspaceId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(workspaceId)) {
      throw new FileSystemError('无效的 OPFS 工作空间 ID', ErrorCode.INVALID_PATH, workspaceId)
    }
    this.workspaceId = workspaceId
  }

  getName(): string {
    return 'OPFS'
  }

  isSupported(): boolean {
    return (
      globalThis.isSecureContext === true &&
      typeof globalThis.navigator?.storage?.getDirectory === 'function' &&
      typeof globalThis.FileSystemFileHandle?.prototype.createWritable === 'function'
    )
  }

  async checkPermission(
    _forcePrompt = false,
    signal?: AbortSignal,
  ): Promise<PermissionCheckResult> {
    try {
      // 每次检查实际访问缓存句柄；目录被外部删除后不得静默重建旧工程。
      await this.read('', async () => {
        signal?.throwIfAborted()
        const root = await this.getRoot()
        signal?.throwIfAborted()
        await root.entries().next()
      })
      signal?.throwIfAborted()
      const accessChanged = !this.hasAccess
      this.hasAccess = true
      return { hasAccess: true, accessChanged }
    } catch (error) {
      signal?.throwIfAborted()
      this.hasAccess = false
      throw error
    }
  }

  getWorkspaceKey(): string {
    return `opfs:${this.workspaceId}`
  }

  async getWorkspaceInfo(): Promise<WorkspaceInfo> {
    await this.checkPermission()
    return { name: this.workspaceId, canChangeWorkspace: false }
  }

  readFile(path: string, signal?: AbortSignal): Promise<string> {
    return this.read(path, async () => {
      const file = await this.getFile(path, signal)
      signal?.throwIfAborted()
      return file.text()
    })
  }

  readFileAsBlob(path: string, signal?: AbortSignal): Promise<Blob> {
    return this.read(path, () => this.getFile(path, signal))
  }

  writeFile(path: string, content: string | Blob, guard?: MutationGuard): Promise<void> {
    return this.mutate(path, () => this.write(path, content, guard), guard)
  }

  writeStream(path: string, produce: StreamProducer, guard?: MutationGuard): Promise<void> {
    // 每个写入器独占随机暂存路径。等待下一帧期间必须允许其他工程提交。
    if (/^\.lightcut-staging\/[\da-f-]+\.(mp4|webm)$/.test(path))
      return this.write(path, produce, guard)
    return this.mutate(path, () => this.write(path, produce, guard), guard)
  }

  deleteFile(path: string, guard?: MutationGuard): Promise<void> {
    return this.mutate(path, () => this.removeFile(path, guard), guard)
  }

  fileExists(path: string, signal?: AbortSignal): Promise<boolean> {
    return this.read(path, async () => {
      try {
        await this.getFileHandle(path, signal)
        return true
      } catch (error) {
        if (error instanceof FileSystemError && error.code === ErrorCode.FILE_NOT_FOUND)
          return false
        throw error
      }
    })
  }

  createDirectory(path: string, guard?: MutationGuard): Promise<void> {
    return this.mutate(
      path,
      async () => {
        await this.getDirectory(this.parts(path, true), true, guard)
      },
      guard,
    )
  }

  deleteDirectory(path: string, recursive = false): Promise<void> {
    return this.mutate(path, async () => {
      const parts = this.parts(path)
      // removeEntry 本身不区分文件和目录，删除前必须检查目标类型。
      await this.getDirectory(parts)
      const parent = await this.getDirectory(parts.slice(0, -1))
      try {
        await parent.removeEntry(parts[parts.length - 1]!, { recursive })
      } catch (error) {
        if (error instanceof Error && error.name === 'InvalidModificationError') {
          throw new FileSystemError('目录不为空', ErrorCode.DIRECTORY_NOT_EMPTY, path, error)
        }
        throw fileSystemFailure(error, path, ErrorCode.DIRECTORY_NOT_FOUND)
      }
    })
  }

  listDirectory(path: string): Promise<FileSystemEntry[]> {
    return this.read(path, async () => {
      const parts = this.parts(path, true)
      const directory = await this.getDirectory(parts)
      const prefix = parts.join('/')
      const entries: FileSystemEntry[] = []
      for await (const [name, handle] of directory.entries()) {
        entries.push({ name, kind: handle.kind, path: prefix ? `${prefix}/${name}` : name })
      }
      return entries
    })
  }

  directoryExists(path: string, signal?: AbortSignal): Promise<boolean> {
    return this.read(path, async () => {
      try {
        await this.getDirectory(this.parts(path, true), false, { signal })
        return true
      } catch (error) {
        if (error instanceof FileSystemError && error.code === ErrorCode.DIRECTORY_NOT_FOUND)
          return false
        throw error
      }
    })
  }

  readFiles(paths: string[]): Promise<Map<string, string>> {
    return this.read('', async () => {
      const results = new Map<string, string>()
      await Promise.all(
        paths.map(async (path) => {
          try {
            results.set(path, await (await this.getFile(path)).text())
          } catch (error) {
            console.error('[OPFS] 读取文件失败', path, fileSystemFailure(error, path))
          }
        }),
      )
      return results
    })
  }

  writeFiles(files: Map<string, string>): Promise<void> {
    return this.mutate('', async () => {
      let firstError: FileSystemError | undefined
      for (const [path, content] of files) {
        try {
          await this.write(path, content)
        } catch (error) {
          firstError ??= fileSystemFailure(error, path)
        }
      }
      if (firstError) throw firstError
    })
  }

  copyFile(source: string, dest: string): Promise<void> {
    return this.mutate(source, async () => {
      if (this.samePath(source, dest)) return
      await this.write(dest, await this.getFile(source))
    })
  }

  moveFile(source: string, dest: string): Promise<void> {
    return this.mutate(source, async () => {
      if (this.samePath(source, dest)) return
      await this.write(dest, await this.getFile(source))
      await this.removeFile(source)
    })
  }

  /** 修改串行执行，读操作等待调用前已排队的修改；错误不阻塞后续操作。 */
  private async mutate<T>(
    path: string,
    operation: () => Promise<T>,
    guard?: MutationGuard,
  ): Promise<T> {
    guard?.signal?.throwIfAborted()
    const { tail, result } = enqueueStorageOperation(
      this.mutations,
      () => {
        guard?.assertActive?.()
        return this.run(path, operation)
      },
      guard?.signal,
    )
    this.mutations = tail
    try {
      return await result
    } catch (error) {
      guard?.signal?.throwIfAborted()
      throw error
    }
  }

  private read<T>(path: string, operation: () => Promise<T>): Promise<T> {
    return this.mutations.then(() => this.run(path, operation))
  }

  private async run<T>(path: string, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error) {
      throw fileSystemFailure(error, path)
    }
  }

  private getRoot(): Promise<FileSystemDirectoryHandle> {
    if (!this.rootPromise) {
      this.rootPromise = (async () => {
        if (!this.isSupported()) {
          throw new FileSystemError('当前环境不支持 OPFS 工作空间', ErrorCode.NOT_SUPPORTED)
        }
        const root = await navigator.storage.getDirectory()
        const workspaces = await root.getDirectoryHandle('lightcut-workspaces', { create: true })
        return workspaces.getDirectoryHandle(this.workspaceId, { create: true })
      })().catch((error: unknown) => {
        this.rootPromise = undefined
        throw fileSystemFailure(error, this.workspaceId)
      })
    }
    return this.rootPromise
  }

  private parts(path: string, allowRoot = false): string[] {
    const parts = path.split('/').filter(Boolean)
    if (allowRoot && (path === '.' || parts.length === 0)) return []
    if (
      parts.length === 0 ||
      /[\\\0]/.test(path) ||
      /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(parts.join('/')) ||
      parts.some((part) => part === '.' || part === '..')
    ) {
      throw new FileSystemError('无效的工作空间相对路径', ErrorCode.INVALID_PATH, path)
    }
    return parts
  }

  private samePath(source: string, dest: string): boolean {
    return this.parts(source).join('/') === this.parts(dest).join('/')
  }

  private async getDirectory(
    parts: string[],
    create = false,
    guard?: MutationGuard,
  ): Promise<FileSystemDirectoryHandle> {
    guard?.signal?.throwIfAborted()
    let directory = await this.getRoot()
    for (const part of parts) {
      try {
        guard?.signal?.throwIfAborted()
        guard?.assertActive?.()
        directory = await directory.getDirectoryHandle(part, { create })
      } catch (error) {
        throw fileSystemFailure(error, parts.join('/'), ErrorCode.DIRECTORY_NOT_FOUND)
      }
    }
    return directory
  }

  private async getFileHandle(path: string, signal?: AbortSignal): Promise<FileSystemFileHandle> {
    signal?.throwIfAborted()
    const parts = this.parts(path)
    const parent = await this.getDirectory(parts.slice(0, -1), false, { signal })
    signal?.throwIfAborted()
    try {
      return await parent.getFileHandle(parts[parts.length - 1]!, { create: false })
    } catch (error) {
      throw fileSystemFailure(error, path, ErrorCode.FILE_NOT_FOUND)
    }
  }

  private async getFile(path: string, signal?: AbortSignal): Promise<File> {
    const handle = await this.getFileHandle(path, signal)
    signal?.throwIfAborted()
    try {
      return await handle.getFile()
    } catch (error) {
      throw fileSystemFailure(error, path, ErrorCode.FILE_NOT_FOUND)
    }
  }

  private async write(
    path: string,
    content: string | Blob | StreamProducer,
    guard?: MutationGuard,
  ): Promise<void> {
    const parts = this.parts(path)
    const parent = await this.getDirectory(parts.slice(0, -1), true, guard)
    return writeFileInDirectory(parent, parts.at(-1)!, content, guard)
  }

  private async removeFile(path: string, guard?: MutationGuard): Promise<void> {
    const parts = this.parts(path)
    const parent = await abortable(
      this.getDirectory(parts.slice(0, -1), false, guard),
      guard?.signal,
    )
    try {
      // removeEntry 也能删除空目录，先确认这是文件。删除发出后必须等待真实结果。
      guard?.signal?.throwIfAborted()
      await abortable(parent.getFileHandle(parts.at(-1)!), guard?.signal)
      guard?.signal?.throwIfAborted()
      guard?.assertActive?.()
      await parent.removeEntry(parts[parts.length - 1]!)
    } catch (error) {
      throw fileSystemFailure(error, path, ErrorCode.FILE_NOT_FOUND)
    }
  }
}

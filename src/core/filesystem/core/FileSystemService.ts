import { abortable } from '@/core/utils/abortable'
import type { StreamProducer } from '../interfaces/IFileSystemAdapter'
import { withStorageLock } from '@/core/storage/withStorageLock'
import type { IFileSystemAdapter, PermissionCheckResult, FileSystemEntry } from '../interfaces'
import type { WorkspaceInfo } from './types'
import { PathResolver } from './PathResolver'
import { FileSystemError } from '../errors/FileSystemError'
import { ErrorCode } from '../errors/ErrorCodes'

export interface ProjectWriteOptions {
  workspaceKey: string | null
  assertActive?: () => void
  signal?: AbortSignal
}

function projectFilesKey(workspaceKey: string | null, projectId: string) {
  return `project-files:${JSON.stringify([workspaceKey, projectId])}`
}

/**
 * 统一的文件系统服务
 * 通过适配器模式支持不同的存储后端
 */
export class FileSystemService {
  private adapter: IFileSystemAdapter
  private pathResolver: PathResolver
  private readonly deletingProjects = new Set<string>()

  constructor(adapter: IFileSystemAdapter) {
    // 在构造函数中检查适配器支持性
    if (!adapter.isSupported()) {
      throw new FileSystemError(
        `当前环境不支持 ${adapter.getName()} 适配器`,
        ErrorCode.NOT_SUPPORTED,
      )
    }

    this.adapter = adapter
    this.pathResolver = new PathResolver()
  }

  // ==================== 工作空间管理 ====================

  /**
   * 检查并确保工作空间访问权限
   * @param forcePrompt 是否强制弹窗选择
   */
  async checkPermission(
    forcePrompt?: boolean,
    signal?: AbortSignal,
  ): Promise<PermissionCheckResult> {
    try {
      signal?.throwIfAborted()
      return await this.adapter.checkPermission(forcePrompt, signal)
    } catch (error) {
      signal?.throwIfAborted()
      throw this.wrapError(error, '检查工作空间权限失败')
    }
  }

  /**
   * 获取工作空间信息
   */
  async getWorkspaceInfo(): Promise<WorkspaceInfo | null> {
    try {
      return await this.adapter.getWorkspaceInfo()
    } catch (error) {
      throw this.wrapError(error, '获取工作空间信息失败')
    }
  }

  get workspaceKey(): string | null {
    return this.adapter.getWorkspaceKey?.() ?? null
  }

  async getManagedProjectsRoot(): Promise<FileSystemDirectoryHandle | null> {
    return (await this.adapter.getManagedProjectsRoot?.()) ?? null
  }

  /** Queued filesystem mutations recheck the workspace and directory after acquiring the lock. */
  private async mutateProjectPath<T>(
    path: string,
    run: (assertWritable: () => void) => Promise<T>,
    options?: ProjectWriteOptions,
    rootOperation?: 'create' | 'delete',
  ): Promise<T> {
    options?.signal?.throwIfAborted()
    const [root, projectId, ...parts] = path.split('/').filter(Boolean)
    if (root !== 'projects' || !projectId || !this.adapter.getWorkspaceKey) {
      const check = () => {
        options?.signal?.throwIfAborted()
        if (options && options.workspaceKey !== this.workspaceKey) throw new Error('工作区已切换')
        options?.assertActive?.()
      }
      check()
      return run(check)
    }

    const workspaceKey = options ? options.workspaceKey : this.workspaceKey
    const assertActive = () => {
      options?.signal?.throwIfAborted()
      if (!workspaceKey || workspaceKey !== this.workspaceKey) throw new Error('工作区已切换')
      options?.assertActive?.()
    }
    const lockKey = projectFilesKey(workspaceKey, projectId)
    const assertWritable = () => {
      assertActive()
      if (this.deletingProjects.has(lockKey)) throw new Error('工程正在删除')
    }
    assertWritable()
    const deletesProject = rootOperation === 'delete' && parts.length === 0
    if (deletesProject) this.deletingProjects.add(lockKey)
    try {
      return await withStorageLock(
        lockKey,
        async () => {
          assertActive()
          if (!(rootOperation === 'create' && parts.length === 0) && !deletesProject) {
            if (this.deletingProjects.has(lockKey)) throw new Error('工程正在删除')
            if (
              !(await this.directoryExists(this.paths.getProjectPath(projectId), options?.signal))
            ) {
              throw new Error('工程目录不存在')
            }
            assertWritable()
          }
          return run(assertWritable)
        },
        options?.signal,
      )
    } finally {
      if (deletesProject) this.deletingProjects.delete(lockKey)
    }
  }

  // ==================== 文件操作（委托给适配器） ====================

  waitForProjectWrites(
    projectId: string,
    workspaceKey: string,
    signal?: AbortSignal,
  ): Promise<void> {
    return withStorageLock(projectFilesKey(workspaceKey, projectId), async () => {}, signal)
  }

  /** 只读操作可以立即解除等待；适配器用相同信号阻止排队或分步读取继续。 */
  private async readOnly<T>(
    path: string,
    signal: AbortSignal | undefined,
    message: string,
    read: () => Promise<T>,
  ): Promise<T> {
    signal?.throwIfAborted()
    try {
      return await abortable(read(), signal)
    } catch (error) {
      signal?.throwIfAborted()
      throw this.wrapError(error, message, path)
    }
  }

  readFile(path: string, signal?: AbortSignal): Promise<string> {
    return this.readOnly(path, signal, `读取文件失败: ${path}`, () =>
      this.adapter.readFile(path, signal),
    )
  }

  readFileAsBlob(path: string, signal?: AbortSignal): Promise<Blob> {
    return this.readOnly(path, signal, `读取文件失败: ${path}`, () =>
      this.adapter.readFileAsBlob(path, signal),
    )
  }

  async writeFile(
    path: string,
    content: string | Blob,
    options?: ProjectWriteOptions,
  ): Promise<void> {
    try {
      await this.mutateProjectPath(
        path,
        (assertActive) =>
          this.adapter.writeFile(path, content, { assertActive, signal: options?.signal }),
        options,
      )
    } catch (error) {
      options?.signal?.throwIfAborted()
      throw this.wrapError(error, `写入文件失败: ${path}`, path)
    }
  }

  /** 整个定位写入占用一次工程队列。回调内不得嵌套同一工程的文件操作。 */
  async writeStream(path: string, produce: StreamProducer, options: ProjectWriteOptions) {
    await this.mutateProjectPath(
      path,
      async (assertWritable) => {
        if (!this.adapter.writeStream) throw new Error('当前文件系统不支持流式写入')
        await this.adapter.writeStream(
          path,
          async (write) => {
            assertWritable()
            await produce((position, data) => {
              assertWritable()
              return write(position, data)
            })
            assertWritable()
          },
          { assertActive: assertWritable, signal: options.signal },
        )
      },
      options,
    )
  }

  /** Publish the new source before queued writes can run. */
  async commitLinkedMediaMeta(
    path: string,
    content: string,
    options: ProjectWriteOptions,
    commit: 'create' | { onCommitted: () => void },
  ): Promise<void> {
    try {
      await this.mutateProjectPath(
        path,
        async (assertWritable) => {
          if (commit === 'create') {
            if (await this.fileExists(path, options.signal)) throw new Error('目标文件已存在')
            assertWritable()
          }

          // 失败时由持有原文件句柄的适配器清理，不能按路径删除后来出现的同名文件。
          await this.adapter.writeFile(path, content, {
            assertActive: assertWritable,
            signal: options.signal,
          })
          if (commit !== 'create') commit.onCommitted()
        },
        options,
      )
    } catch (error) {
      options?.signal?.throwIfAborted()
      throw this.wrapError(error, `写入文件失败: ${path}`, path)
    }
  }

  async deleteFile(path: string, options?: ProjectWriteOptions): Promise<void> {
    try {
      await this.mutateProjectPath(
        path,
        (assertActive) => this.adapter.deleteFile(path, { assertActive, signal: options?.signal }),
        options,
      )
    } catch (error) {
      options?.signal?.throwIfAborted()
      throw this.wrapError(error, `删除文件失败: ${path}`, path)
    }
  }

  fileExists(path: string, signal?: AbortSignal): Promise<boolean> {
    return this.readOnly(path, signal, `检查文件是否存在失败: ${path}`, () =>
      this.adapter.fileExists(path, signal),
    )
  }

  // ==================== 目录操作（委托给适配器） ====================

  async createDirectory(path: string, options?: ProjectWriteOptions): Promise<void> {
    try {
      await this.mutateProjectPath(
        path,
        (assertActive) =>
          this.adapter.createDirectory(path, { assertActive, signal: options?.signal }),
        options,
        'create',
      )
    } catch (error) {
      options?.signal?.throwIfAborted()
      throw this.wrapError(error, `创建目录失败: ${path}`, path)
    }
  }

  async deleteDirectory(
    path: string,
    recursive?: boolean,
    options?: ProjectWriteOptions,
  ): Promise<void> {
    try {
      await this.mutateProjectPath(
        path,
        () => this.adapter.deleteDirectory(path, recursive),
        options,
        'delete',
      )
    } catch (error) {
      throw this.wrapError(error, `删除目录失败: ${path}`, path)
    }
  }

  async listDirectory(path: string): Promise<FileSystemEntry[]> {
    try {
      return await this.adapter.listDirectory(path)
    } catch (error) {
      throw this.wrapError(error, `列出目录内容失败: ${path}`, path)
    }
  }

  directoryExists(path: string, signal?: AbortSignal): Promise<boolean> {
    return this.readOnly(path, signal, `检查目录是否存在失败: ${path}`, () =>
      this.adapter.directoryExists(path, signal),
    )
  }

  // ==================== 批量操作（委托给适配器） ====================

  async readFiles(paths: string[]): Promise<Map<string, string>> {
    try {
      return await this.adapter.readFiles(paths)
    } catch (error) {
      throw this.wrapError(error, `批量读取文件失败`)
    }
  }

  async writeFiles(files: Map<string, string>): Promise<void> {
    try {
      const options = { workspaceKey: this.workspaceKey }
      await Promise.all([...files].map(([path, content]) => this.writeFile(path, content, options)))
    } catch (error) {
      throw this.wrapError(error, `批量写入文件失败`)
    }
  }

  // ==================== 高级操作（委托给适配器） ====================

  async copyFile(source: string, dest: string): Promise<void> {
    try {
      await this.mutateProjectPath(dest, () => this.adapter.copyFile(source, dest))
    } catch (error) {
      throw this.wrapError(error, `复制文件失败: ${source} -> ${dest}`, source)
    }
  }

  async moveFile(source: string, dest: string): Promise<void> {
    try {
      await this.mutateProjectPath(dest, () => this.adapter.moveFile(source, dest))
    } catch (error) {
      throw this.wrapError(error, `移动文件失败: ${source} -> ${dest}`, source)
    }
  }

  // ==================== 便捷方法 ====================

  async writeAgentAttachment(
    projectId: string,
    attachmentId: string,
    mimeType: string,
    original: Blob,
  ): Promise<string> {
    const path = this.paths.getAgentAttachmentPath(projectId, attachmentId, mimeType)
    await this.writeFile(path, original)
    return path
  }

  async readAgentAttachment(
    projectId: string,
    attachmentId: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<Blob> {
    this.paths.assertAgentAttachmentPath(projectId, attachmentId, path)
    return this.readFileAsBlob(path, signal)
  }

  async deleteAgentAttachment(
    projectId: string,
    attachmentId: string,
    path: string,
  ): Promise<void> {
    this.paths.assertAgentAttachmentPath(projectId, attachmentId, path)
    await this.deleteFile(path)
  }

  /**
   * 获取路径解析器
   */
  get paths(): PathResolver {
    return this.pathResolver
  }

  /**
   * 获取当前适配器名称
   */
  getAdapterName(): string {
    return this.adapter.getName()
  }

  /**
   * 检查适配器是否支持
   */
  isSupported(): boolean {
    return this.adapter.isSupported()
  }

  // ==================== 错误处理 ====================

  private wrapError(error: unknown, message: string, path?: string): FileSystemError {
    if (error instanceof FileSystemError) {
      return error
    }

    const cause = error instanceof Error ? error : new Error(String(error))
    return new FileSystemError(message, ErrorCode.OPERATION_FAILED, path, cause)
  }
}

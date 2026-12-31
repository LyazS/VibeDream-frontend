import { abortable } from '@/core/utils/abortable'
import type { MutationGuard, StreamProducer } from '../interfaces/IFileSystemAdapter'

/** 两种文件系统都在 close 时发布。只回收这次新建、仍指向同一条目的空文件。 */
export async function writeFileInDirectory(
  parent: FileSystemDirectoryHandle,
  name: string,
  content: string | Blob | StreamProducer,
  guard?: MutationGuard,
) {
  const check = () => {
    guard?.signal?.throwIfAborted()
    guard?.assertActive?.()
  }
  check()
  let handle: FileSystemFileHandle
  let created = false
  try {
    handle = await abortable(parent.getFileHandle(name), guard?.signal)
  } catch (error) {
    guard?.signal?.throwIfAborted()
    if (!(error instanceof Error && error.name === 'NotFoundError')) throw error
    check()
    handle = await parent.getFileHandle(name, { create: true })
    created = true
  }
  let writable: FileSystemWritableFileStream | undefined
  let aborting: Promise<void> | undefined
  const stop = () => {
    const stream = writable
    if (stream && !aborting) {
      aborting = stream.abort().catch((error) => console.warn('中止写流失败', error))
    }
  }
  try {
    check()
    const stream = await handle.createWritable()
    writable = stream
    check()
    // 流式生产者（如编码器）先响应取消并停止数据源，再由下方统一撤销文件流。
    if (typeof content !== 'function')
      guard?.signal?.addEventListener('abort', stop, { once: true })
    try {
      if (typeof content === 'function') {
        await content((position, data) => {
          check()
          return stream.write({ type: 'write', position, data })
        })
      } else await stream.write(content)
      check()
    } finally {
      // close 发出后必须等实际结果，不能再由信号中断提交。
      guard?.signal?.removeEventListener('abort', stop)
    }
    await stream.close()
  } catch (error) {
    stop()
    await aborting
    if (created) {
      try {
        const current = await parent.getFileHandle(name)
        if (
          (current === handle || (await current.isSameEntry(handle))) &&
          (await current.getFile()).size === 0
        )
          await parent.removeEntry(name)
      } catch (cleanupError) {
        console.warn('清理新建文件失败', cleanupError)
      }
    }
    guard?.signal?.throwIfAborted()
    throw error
  }
}

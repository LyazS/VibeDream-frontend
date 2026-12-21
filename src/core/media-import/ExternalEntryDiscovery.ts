/**
 * 在 drop 事件同步阶段获取文件系统句柄，供资产库导入使用。
 * Chromium 在事件结束后可能会失效拖放权限，因此必须立即调用 getAsFileSystemHandle。
 */
export async function captureDroppedRoots(items: DataTransferItemList | DataTransferItem[]) {
  const handles = Array.from(items)
    .filter((item) => item.kind === 'file')
    .map((item) => {
      const getAsFileSystemHandle = item.getAsFileSystemHandle
      return typeof getAsFileSystemHandle === 'function'
        ? getAsFileSystemHandle.call(item).catch(() => null)
        : Promise.resolve(null)
    })

  const roots = (await Promise.all(handles)).filter(
    (handle): handle is FileSystemFileHandle | FileSystemDirectoryHandle =>
      handle?.kind === 'file' || handle?.kind === 'directory',
  )
  return { roots, unreadable: handles.length - roots.length }
}

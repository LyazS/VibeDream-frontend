import { hashBlob } from '@/core/utils/hashBlob'

/**
 * 文本正文版本：UTF-8 字节的 SHA-256 hex。
 *
 * 版本由内容本身计算，不使用内存自增计数，因此同一内容在任何调用、
 * 任何工程会话中都会得到相同版本；读取和保存两侧用同一函数比较。
 */
export async function computeTextRevision(value: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  return hashBlob(new Blob([value]), signal)
}

import { abortable } from '@/core/utils/abortable'
import type { AssetContent, AssetPackageFileContent } from './types'

/**
 * 正文长度：文本按 UTF-8 计算，二进制直接读 Blob.size，不物化字节。
 * 兼容旧调用方传入的 Uint8Array（例如尚未迁移的测试与外部创建入口）。
 */
export function assetContentByteLength(content: AssetContent): number {
  if (content.kind === 'text') return new TextEncoder().encode(content.value).length
  const value = content.value as Blob | Uint8Array
  return ArrayBuffer.isView(value) ? value.byteLength : value.size
}

/**
 * 打包消费方（效果包、JavaScript 运行时）仍然需要可直接解析的字节，
 * 只在进入打包契约时物化一次。
 */
export async function toPackageFileContent(
  content: AssetContent,
  signal?: AbortSignal,
): Promise<AssetPackageFileContent> {
  signal?.throwIfAborted()
  if (content.kind === 'text') return content
  const value = content.value as Blob | Uint8Array
  if (ArrayBuffer.isView(value)) return { kind: 'binary', value }
  const bytes = await abortable(value.arrayBuffer(), signal)
  signal?.throwIfAborted()
  return { kind: 'binary', value: new Uint8Array(bytes) }
}

/** 兼容旧调用方：File/Blob 原样返回，字节数组包装成 Blob。 */
export function toContentBlob(value: Blob | Uint8Array): Blob {
  return ArrayBuffer.isView(value) ? new Blob([value as BlobPart]) : value
}

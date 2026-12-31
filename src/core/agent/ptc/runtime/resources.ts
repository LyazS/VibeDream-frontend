import type { assetFiles } from '@/core/asset/files'
import type { MaskStream } from '../modules/ai/segmentation'
import type { VisionStream } from '../modules/ai/mediapipe'
import { check, type HostMethod } from '../shared/protocol'

type Resources = {
  writer: Awaited<ReturnType<typeof assetFiles.createVideo>>
  mask: MaskStream
  vision: VisionStream
}
type Kind = keyof Resources
type Entry = {
  method: HostMethod
  kind: Kind
  value: Resources[Kind]
  release: () => Promise<unknown>
}

/** 每次执行独占一张资源表，句柄只能由创建它的方法和资源类型使用。 */
export class ExecutionResources {
  private entries?: Map<string, Entry>
  private closed = false
  private failed = false
  get size() {
    return this.entries?.size ?? 0
  }

  async register<K extends Kind>(
    kind: K,
    method: HostMethod,
    value: Resources[K],
    release: () => Promise<unknown>,
    verify: () => void,
  ) {
    try {
      verify()
      check(!this.closed, '执行已结束', 'invalid_handle')
      const id = crypto.randomUUID()
      this.entries ??= new Map()
      this.entries.set(id, { kind, method, value, release })
      return id
    } catch (error) {
      await this.cleanup(release)
      throw error
    }
  }
  get<K extends Kind>(kind: K, method: HostMethod, id: string): Resources[K] {
    const item = this.entries?.get(id)
    check(
      item && item.kind === kind && item.method === method,
      '资源已关闭或不属于当前操作',
      'invalid_handle',
    )
    return item.value as Resources[K]
  }
  /** 交给自身具备完整收尾逻辑的终结操作，后续调用不得再取得该对象。 */
  take<K extends Kind>(kind: K, method: HostMethod, id: string) {
    const value = this.get(kind, method, id)
    this.entries!.delete(id)
    return value
  }
  async release(kind: Kind, method: HostMethod, id: string) {
    // next() 在最后一帧关闭流后也可能发现源已变更。收尾必须幂等且保留原错误。
    const item = this.entries?.get(id)
    if (!item) return
    this.take(kind, method, id)
    await this.cleanup(item.release)
  }
  /** 资源自身的清理失败不覆盖调用的停止原因，统一交给会话决定是否销毁环境。 */
  async cleanup(release: () => void | Promise<unknown>) {
    try {
      await release()
    } catch (error) {
      this.cleanupFailed(error)
    }
  }
  cleanupFailed(error: unknown) {
    this.failed = true
    console.warn('释放脚本资源失败', error)
  }
  async dispose() {
    this.closed = true
    if (this.entries) {
      for (const [id, entry] of [...this.entries].reverse()) {
        this.entries.delete(id)
        await this.cleanup(entry.release)
      }
    }
    return !this.failed
  }
}

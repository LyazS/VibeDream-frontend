import { abortable } from '@/core/utils/abortable'

type Probe = { pending: Promise<boolean>; subscribers: number }

/** 只存设备事实。同一配置共享请求，异常和无人等待的请求不写入缓存。 */
export class EncoderProbes<T extends object> {
  private readonly results = new Map<string, boolean | Probe>()
  private encoder?: T
  constructor(private readonly test: (encoder: T, type: string) => Promise<boolean>) {}
  invalidate(type: string) {
    this.results.delete(type)
  }
  async supports(encoder: T | undefined, type: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (this.encoder !== encoder) {
      this.results.clear()
      this.encoder = encoder
    }
    if (!encoder) return false
    const cached = this.results.get(type)
    if (typeof cached === 'boolean') return cached
    const probe = cached ?? { pending: this.test(encoder, type), subscribers: 0 }
    if (!cached) this.results.set(type, probe)
    probe.subscribers++
    try {
      const supported = await abortable(probe.pending, signal)
      if (this.results.get(type) === probe) this.results.set(type, supported)
      return supported
    } catch {
      signal?.throwIfAborted()
      return false
    } finally {
      // 仍有订阅者的探测继续。失去全部订阅者的挂起请求不能阻塞下次执行。
      probe.subscribers--
      if (!probe.subscribers && this.results.get(type) === probe) this.results.delete(type)
    }
  }
}

import { abortable } from '@/core/utils/abortable'
import { markRaw } from 'vue'
import type {
  CustomEffectCompileResult,
  CustomEffectPackage,
  CustomEffectRenderRequest,
  CustomEffectTimelineItemData,
} from './types'
import { CustomEffectInstance } from './CustomEffectInstance'
import { customEffectPackageRepository } from './packageRepository'
import { getCustomEffectSlotParamKeys } from './textureSlots'

interface Rebuild {
  controller: AbortController
  promise: Promise<CustomEffectCompileResult>
  subscribers: number
  items: CustomEffectTimelineItemData[]
}

interface ItemEntry {
  item: CustomEffectTimelineItemData
  preview?: AbortController
  instance?: CustomEffectInstance
  compiling?: CustomEffectInstance
  pending?: Promise<CustomEffectInstance>
  failure?: string
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 同包复用文件快照。条目身份标记实例的生命周期，删除后即使复用同一 ID 也不会接收旧结果。 */
export class CustomEffectRegistry {
  private readonly packageCache = new Map<string, Promise<CustomEffectPackage>>()
  private readonly entries = new Map<string, ItemEntry>()
  private readonly recompilePromises = new Map<string, Rebuild>()

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly onCleanupError?: (error: unknown) => void,
  ) {}

  private entryFor(item: CustomEffectTimelineItemData): ItemEntry {
    let entry = this.entries.get(item.id)
    if (entry && entry.item !== item) {
      this.disposeItem(item.id)
      entry = undefined
    }
    if (!entry) {
      entry = { item }
      this.entries.set(item.id, entry)
    }
    return entry
  }

  private isCurrent(entry: ItemEntry): boolean {
    return this.entries.get(entry.item.id) === entry
  }

  async ensureInstance(
    item: CustomEffectTimelineItemData,
    snapshot?: CustomEffectPackage,
    signal?: AbortSignal,
  ): Promise<CustomEffectInstance> {
    signal?.throwIfAborted()
    const entry = this.entryFor(item)
    const rebuilding = this.recompilePromises.get(item.effectDirectoryId)
    if (rebuilding?.items.some((previous) => previous.id === item.id && previous !== item)) {
      // 相同 ID 的新片段不订阅旧片段尚未发布的源码。
      this.recompilePromises.delete(item.effectDirectoryId)
      rebuilding.controller.abort(new Error('效果项已变化'))
    } else if (rebuilding) {
      // 普通预览没有外部信号。删除片段时也要撤销它对在途重编译的订阅。
      const preview = (entry.preview ??= new AbortController()).signal
      await this.subscribe(
        item.effectDirectoryId,
        rebuilding,
        signal ? AbortSignal.any([signal, preview]) : preview,
      )
    }
    signal?.throwIfAborted()
    if (!this.isCurrent(entry)) throw new Error('效果项已移除')
    if (entry.pending) return abortable(entry.pending, signal)
    if (entry.instance) return entry.instance
    if (entry.failure !== undefined) throw new Error(entry.failure)
    return this.compileItem(entry, snapshot, signal)
  }

  async render(
    item: CustomEffectTimelineItemData,
    request: CustomEffectRenderRequest,
  ): Promise<void> {
    const { signal } = request
    const instance = await this.ensureInstance(item, undefined, signal)
    signal?.throwIfAborted()
    const entry = this.entries.get(item.id)
    if (!entry || entry.instance !== instance) throw new Error('效果实例已失效')
    try {
      await abortable(instance.render(request), signal)
    } catch (error) {
      signal?.throwIfAborted()
      if (entry.instance !== instance) throw error
      const path = instance.effectPackage.directoryPath ?? item.effectDirectoryId
      const message = `${path} · 渲染帧 ${request.timing.timelineFrame} · ${messageOf(error)}`
      this.fail(entry, message)
      throw new Error(message)
    }
  }

  /** 同一目录合并重编译。离屏渲染只共享这次核对过的源码和资源，独立创建实例。 */
  async recompilePackage(
    directoryId: string,
    items: CustomEffectTimelineItemData[],
    trigger: 'manual' | 'offscreen' = 'manual',
    signal?: AbortSignal,
  ): Promise<CustomEffectCompileResult> {
    signal?.throwIfAborted()
    let task = this.recompilePromises.get(directoryId)
    if (
      task &&
      (task.items.length !== items.length || items.some((item, i) => task!.items[i] !== item))
    ) {
      task.controller.abort(new Error('效果项已变化'))
      task = undefined
    }
    if (!task) {
      const controller = new AbortController()
      const promise = this.rebuild(
        directoryId,
        items.map((item) => this.entryFor(item)),
        controller.signal,
      )
      task = { controller, promise, subscribers: 0, items: [...items] }
      this.recompilePromises.set(directoryId, task)
      const done = () => {
        if (this.recompilePromises.get(directoryId) === task)
          this.recompilePromises.delete(directoryId)
      }
      void promise.then(done, done)
    }
    const result = await this.subscribe(directoryId, task, signal)
    if (trigger === 'offscreen') return result
    return { directoryId, compiledItemIds: result.compiledItemIds, failures: result.failures }
  }

  private async subscribe(directoryId: string, task: Rebuild, signal?: AbortSignal) {
    task.subscribers++
    // abort 同步移除最后一个订阅，下一次请求不会接入一个即将结束的任务。
    let subscribed = true
    const leave = () => {
      if (!subscribed) return
      subscribed = false
      if (--task.subscribers === 0 && this.recompilePromises.get(directoryId) === task) {
        this.recompilePromises.delete(directoryId)
        task.controller.abort()
      }
    }
    signal?.addEventListener('abort', leave, { once: true })
    try {
      return await abortable(task.promise, signal)
    } finally {
      signal?.removeEventListener('abort', leave)
      leave()
    }
  }

  private async rebuild(
    directoryId: string,
    entries: ItemEntry[],
    signal: AbortSignal,
  ): Promise<CustomEffectCompileResult> {
    // 排在首轮编译之后，避免两次构建并发写入同一时间轴项。
    await abortable(Promise.allSettled(entries.map((entry) => entry.pending)), signal)
    signal.throwIfAborted()
    const result: CustomEffectCompileResult = { directoryId, compiledItemIds: [], failures: [] }

    let snapshot: CustomEffectPackage
    try {
      snapshot = await abortable(
        customEffectPackageRepository.readPackage(directoryId, signal),
        signal,
      )
    } catch (error) {
      signal.throwIfAborted()
      this.packageCache.delete(directoryId)
      const message = messageOf(error)
      for (const entry of entries) {
        if (!this.isCurrent(entry)) continue
        this.fail(entry, message)
        result.failures.push({ itemId: entry.item.id, message })
      }
      return result
    }

    // 同包各实例先独立编译。最后一个订阅者取消时，保留旧预览和缓存。
    const candidates = new Map<ItemEntry, CustomEffectInstance | string>()
    try {
      for (const entry of entries) {
        signal.throwIfAborted()
        if (!this.isCurrent(entry)) continue
        try {
          const instance = markRaw(new CustomEffectInstance(this.gl, snapshot))
          candidates.set(entry, instance)
          await abortable(instance.ensureCompiled(signal), signal)
        } catch (error) {
          signal.throwIfAborted()
          const candidate = candidates.get(entry)
          if (candidate && typeof candidate !== 'string')
            this.disposeInstance(entry.item, candidate)
          candidates.set(entry, messageOf(error))
        }
      }

      signal.throwIfAborted()
      // 同步发布快照和实例，已移除的片段只需回收候选。
      this.packageCache.set(directoryId, Promise.resolve(snapshot))
      for (const [entry, candidate] of candidates) {
        if (!this.isCurrent(entry)) continue
        if (typeof candidate === 'string') {
          this.fail(entry, candidate)
          result.failures.push({ itemId: entry.item.id, message: candidate })
        } else {
          this.install(entry, candidate)
          result.compiledItemIds.push(entry.item.id)
        }
        candidates.delete(entry)
      }
      return { ...result, snapshot }
    } finally {
      for (const [entry, candidate] of candidates)
        if (typeof candidate !== 'string') this.disposeInstance(entry.item, candidate)
    }
  }

  private install(entry: ItemEntry, instance: CustomEffectInstance) {
    const { item } = entry
    this.disposeInstance(item, entry.instance)
    entry.instance = instance
    entry.failure = undefined
    item.runtime.slotParamKeys = getCustomEffectSlotParamKeys(instance.effectPackage.config.params)
    item.runtime.effectInstance = instance
    item.runtime.error = undefined
    item.timelineStatus = 'ready'
  }

  disposeItem(itemId: string): void {
    const entry = this.entries.get(itemId)
    if (!entry) return
    this.entries.delete(itemId)
    entry.preview?.abort(new Error('效果项已移除'))
    this.release(entry)
  }

  dispose(): void {
    for (const id of this.entries.keys()) this.disposeItem(id)
    this.packageCache.clear()
    for (const task of this.recompilePromises.values())
      task.controller.abort(new Error('效果包编译已取消'))
    this.recompilePromises.clear()
  }

  private release(entry: ItemEntry): void {
    const { instance, compiling, item } = entry
    entry.compiling = undefined
    entry.instance = undefined
    entry.failure = undefined
    item.runtime.effectInstance = undefined
    item.runtime.error = undefined
    item.runtime.slotParamKeys = undefined
    this.disposeInstance(item, compiling)
    this.disposeInstance(item, instance)
  }

  private disposeInstance(item: CustomEffectTimelineItemData, instance?: CustomEffectInstance) {
    if (instance)
      void instance.dispose().catch((error) => {
        if (this.onCleanupError) return this.onCleanupError(error)
        console.error(`[custom-effect] 释放实例失败: ${item.id}`, error)
      })
  }

  private fail(entry: ItemEntry, message: string): void {
    this.release(entry)
    entry.failure = message
    entry.item.timelineStatus = 'error'
    entry.item.runtime.error = message
  }

  private async compileItem(
    entry: ItemEntry,
    snapshot?: CustomEffectPackage,
    signal?: AbortSignal,
  ): Promise<CustomEffectInstance> {
    const { item } = entry
    const status = item.timelineStatus
    const previousError = item.runtime.error
    item.timelineStatus = 'loading'
    item.runtime.error = undefined
    const compile = async () => {
      const pkg =
        snapshot ??
        (await (signal
          ? abortable(
              customEffectPackageRepository.readPackage(item.effectDirectoryId, signal),
              signal,
            )
          : this.loadPackage(item.effectDirectoryId)))
      signal?.throwIfAborted()
      if (!this.isCurrent(entry)) throw new Error('效果项已移除')
      const instance = markRaw(new CustomEffectInstance(this.gl, pkg))
      entry.compiling = instance
      await abortable(instance.ensureCompiled(signal), signal)
      signal?.throwIfAborted()
      if (!this.isCurrent(entry) || entry.compiling !== instance) throw new Error('效果实例已失效')
      entry.compiling = undefined
      this.install(entry, instance)
      return instance
    }
    entry.pending = compile()
    try {
      return await entry.pending
    } catch (error) {
      if (this.isCurrent(entry)) {
        if (signal?.aborted) {
          this.disposeInstance(item, entry.compiling)
          entry.compiling = undefined
          item.timelineStatus = status
          item.runtime.error = previousError
        } else this.fail(entry, messageOf(error))
      }
      throw error
    } finally {
      entry.pending = undefined
    }
  }

  private loadPackage(directoryId: string): Promise<CustomEffectPackage> {
    const cached = this.packageCache.get(directoryId)
    if (cached) return cached
    const pending = customEffectPackageRepository.readPackage(directoryId)
    this.packageCache.set(directoryId, pending)
    pending.catch(() => {
      if (this.packageCache.get(directoryId) === pending) this.packageCache.delete(directoryId)
    })
    return pending
  }
}

import { isEqual } from 'lodash'
import { markRaw } from 'vue'
import { getSubjectTrackParamKeys } from './config'
import type {
  CustomEffectCompileResult,
  CustomEffectPackage,
  CustomEffectRenderRequest,
  CustomEffectTimelineItemData,
} from './types'
import { CustomEffectInstance } from './CustomEffectInstance'
import { customEffectPackageRepository } from './packageRepository'
import { getCustomEffectSlotParamKeys } from './textureSlots'

interface ItemEntry {
  item: CustomEffectTimelineItemData
  instance?: CustomEffectInstance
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
  private readonly recompilePromises = new Map<string, Promise<CustomEffectCompileResult>>()
  private generation = 0

  constructor(private readonly gl: WebGL2RenderingContext) {}

  private entryFor(item: CustomEffectTimelineItemData): ItemEntry {
    let entry = this.entries.get(item.id)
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
  ): Promise<CustomEffectInstance> {
    const entry = this.entryFor(item)
    const rebuilding = this.recompilePromises.get(item.effectDirectoryId)
    if (rebuilding) await rebuilding
    if (!this.isCurrent(entry)) throw new Error('效果项已移除')
    if (entry.pending) return entry.pending
    if (entry.instance) return entry.instance
    if (entry.failure !== undefined) throw new Error(entry.failure)
    return this.compileItem(entry, snapshot)
  }

  async render(
    item: CustomEffectTimelineItemData,
    request: CustomEffectRenderRequest,
  ): Promise<void> {
    const instance = await this.ensureInstance(item)
    const entry = this.entries.get(item.id)
    if (!entry || entry.instance !== instance) throw new Error('效果实例已失效')
    try {
      await instance.render(request)
    } catch (error) {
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
  ): Promise<CustomEffectCompileResult> {
    let pending = this.recompilePromises.get(directoryId)
    if (!pending) {
      pending = this.rebuild(
        directoryId,
        items.map((item) => this.entryFor(item)),
        trigger,
      )
      this.recompilePromises.set(directoryId, pending)
    }
    try {
      const result = await pending
      if (trigger === 'offscreen') return result
      return { directoryId, compiledItemIds: result.compiledItemIds, failures: result.failures }
    } finally {
      if (this.recompilePromises.get(directoryId) === pending)
        this.recompilePromises.delete(directoryId)
    }
  }

  private async rebuild(
    directoryId: string,
    entries: ItemEntry[],
    trigger: 'manual' | 'offscreen',
  ): Promise<CustomEffectCompileResult> {
    const generation = this.generation
    const check = () => {
      if (this.generation !== generation) throw new Error('效果包编译已取消')
    }
    // 排在首轮编译之后，避免两次构建并发写入同一时间轴项。
    await Promise.allSettled(entries.map((entry) => entry.pending))
    check()
    const previous = this.packageCache.get(directoryId)
    this.packageCache.delete(directoryId)
    for (const entry of entries) {
      if (!this.isCurrent(entry)) continue
      this.release(entry)
      entry.item.timelineStatus = 'loading'
    }

    const result: CustomEffectCompileResult = { directoryId, compiledItemIds: [], failures: [] }
    const version = crypto.randomUUID()
    const updateVersion = () => {
      for (const entry of entries)
        if (this.isCurrent(entry)) entry.item.runtime.recompileId = version
    }

    let snapshot: CustomEffectPackage
    try {
      snapshot = await this.loadPackage(directoryId)
    } catch (error) {
      check()
      const message = messageOf(error)
      for (const entry of entries) {
        if (!this.isCurrent(entry)) continue
        this.fail(entry, message)
        result.failures.push({ itemId: entry.item.id, message })
      }
      updateVersion()
      return result
    }

    for (const entry of entries) {
      check()
      if (!this.isCurrent(entry)) continue
      try {
        await this.compileItem(entry, snapshot)
        if (this.isCurrent(entry)) result.compiledItemIds.push(entry.item.id)
      } catch (error) {
        if (this.isCurrent(entry))
          result.failures.push({ itemId: entry.item.id, message: messageOf(error) })
      }
    }

    check()
    if (
      trigger === 'manual' ||
      result.failures.length ||
      !isEqual((await previous)?.files, snapshot.files)
    ) {
      updateVersion()
    }
    return { ...result, snapshot }
  }

  disposeItem(itemId: string): void {
    const entry = this.entries.get(itemId)
    if (!entry) return
    this.entries.delete(itemId)
    this.release(entry)
  }

  dispose(): void {
    this.generation++
    for (const id of this.entries.keys()) this.disposeItem(id)
    this.packageCache.clear()
    this.recompilePromises.clear()
  }

  private release(entry: ItemEntry): void {
    const { instance, item } = entry
    entry.instance = undefined
    entry.failure = undefined
    item.runtime.effectInstance = undefined
    item.runtime.error = undefined
    item.runtime.slotParamKeys = undefined
    item.runtime.subjectTrackParamKeys = undefined
    item.runtime.pinnedSubjectTracks = undefined
    if (instance)
      void instance.dispose().catch((error) => {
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
  ): Promise<CustomEffectInstance> {
    const { item } = entry
    item.timelineStatus = 'loading'
    item.runtime.error = undefined
    const compile = async () => {
      const pkg = snapshot ?? (await this.loadPackage(item.effectDirectoryId))
      if (!this.isCurrent(entry)) throw new Error('效果项已移除')
      const instance = markRaw(new CustomEffectInstance(this.gl, pkg))
      entry.instance = instance
      await instance.ensureCompiled()
      if (!this.isCurrent(entry) || entry.instance !== instance) throw new Error('效果实例已失效')
      item.runtime.slotParamKeys = getCustomEffectSlotParamKeys(pkg.config.params)
      item.runtime.subjectTrackParamKeys = getSubjectTrackParamKeys(pkg.config.params)
      item.runtime.effectInstance = instance
      item.timelineStatus = 'ready'
      return instance
    }
    entry.pending = compile()
    try {
      return await entry.pending
    } catch (error) {
      if (this.isCurrent(entry)) this.fail(entry, messageOf(error))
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

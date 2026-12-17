import { getSubjectTrackParamKeys } from './config'
import { isEqual } from 'lodash'
import type {
  CustomEffectCompileResult,
  CustomEffectPackage,
  CustomEffectRenderRequest,
  CustomEffectTimelineItemData,
} from './types'
import { CustomEffectInstance } from './CustomEffectInstance'
import { customEffectPackageRepository } from './packageRepository'
import { getCustomEffectSlotParamKeys } from './textureSlots'

/**
 * 效果包级缓存和效果项实例注册表。
 *
 * 实例在首次渲染时编译并按时间轴项缓存；效果包内容修改后不会自动失效，
 * 手动编译和视频导出会通过 recompilePackage() 重建预览实例。时间轴截帧只重建
 * 「命中本次截帧范围且轨道可见」的效果项所属的包，范围之外的效果包保持原样。
 */
export class CustomEffectRegistry {
  private readonly packageCache = new Map<string, Promise<CustomEffectPackage>>()
  private readonly instances = new Map<string, CustomEffectInstance>()
  private readonly instancePromises = new Map<string, Promise<CustomEffectInstance>>()
  private readonly failedInstances = new Map<string, string>()
  private readonly recompilePromises = new Map<string, Promise<CustomEffectCompileResult>>()

  constructor(private readonly gl: WebGL2RenderingContext) {}

  async ensureInstance(item: CustomEffectTimelineItemData): Promise<CustomEffectInstance> {
    const recompiling = this.recompilePromises.get(item.effectDirectoryId)
    if (recompiling) {
      await recompiling
      const compiled = this.instances.get(item.id)
      if (compiled) return compiled
      const failed = this.failedInstances.get(item.id)
      if (failed !== undefined) throw new Error(failed)
    }

    const existing = this.instances.get(item.id)
    if (existing) return existing

    const pending = this.instancePromises.get(item.id)
    if (pending) return pending

    const failed = this.failedInstances.get(item.id)
    if (failed !== undefined) throw new Error(failed)

    return this.compileItem(item)
  }

  async render(
    item: CustomEffectTimelineItemData,
    request: CustomEffectRenderRequest,
  ): Promise<void> {
    try {
      const instance = await this.ensureInstance(item)
      await instance.render(request)
      item.timelineStatus = 'ready'
      item.runtime.error = undefined
    } catch (error) {
      item.timelineStatus = 'error'
      item.runtime.error = error instanceof Error ? error.message : String(error)
      throw error
    }
  }

  /**
   * 重新编译一个效果包。
   *
   * 会丢弃包缓存和旧实例，重新读取当前目录内容，然后按顺序重建传入项。
   * 返回每个时间轴项的编译结果；单个项失败不会阻止其他项继续编译。
   */
  async recompilePackage(
    directoryId: string,
    items: CustomEffectTimelineItemData[],
    trigger: 'manual' | 'offscreen' = 'manual',
  ): Promise<CustomEffectCompileResult> {
    const pending = this.recompilePromises.get(directoryId)
    if (pending) return pending

    const recompilePromise = (async () => {
      // 先等待同项的在途编译结束，避免旧结果覆盖新实例。
      for (const item of items) {
        const compiling = this.instancePromises.get(item.id)
        if (compiling) await compiling.catch(() => undefined)
      }

      const previous = this.packageCache.get(directoryId)
      this.invalidatePackage(directoryId)

      for (const item of items) {
        this.failedInstances.delete(item.id)
        item.runtime.effectInstance = undefined
        item.runtime.error = undefined
        item.runtime.slotParamKeys = undefined
        item.runtime.subjectTrackParamKeys = undefined
        item.runtime.pinnedSubjectTracks = undefined
        item.timelineStatus = 'loading'
      }

      const updateVersion = () => {
        const id = crypto.randomUUID()
        for (const item of items) item.runtime.recompileId = id
      }
      let effectPackage: CustomEffectPackage
      try {
        effectPackage = await customEffectPackageRepository.readPackage(directoryId)
        this.packageCache.set(directoryId, Promise.resolve(effectPackage))
        // 包一读出来就把槽位参数名写进每个项的 runtime：编译失败的项虽然不进渲染队列，
        // 但「这条包声明了哪些槽位」仍是事实，拖放校验与面板钉住判断都读这个字段。
        // 写入之后渲染器也不会再为该项等待编译（它只处理尚未写入的项）。
        const slotParamKeys = getCustomEffectSlotParamKeys(effectPackage.config.params)
        const subjectTrackParamKeys = getSubjectTrackParamKeys(effectPackage.config.params)
        for (const item of items) {
          item.runtime.slotParamKeys = slotParamKeys
          item.runtime.subjectTrackParamKeys = subjectTrackParamKeys
        }
      } catch (error) {
        updateVersion()
        const message = error instanceof Error ? error.message : String(error)
        for (const item of items) {
          this.failedInstances.set(item.id, message)
          item.timelineStatus = 'error'
          item.runtime.error = message
        }
        return {
          directoryId,
          compiledItemIds: [],
          failures: items.map((item) => ({ itemId: item.id, message })),
        }
      }

      const compiledItemIds: string[] = []
      const failures: CustomEffectCompileResult['failures'] = []
      for (const item of items) {
        try {
          await this.compileItem(item, effectPackage)
          compiledItemIds.push(item.id)
        } catch (error) {
          failures.push({
            itemId: item.id,
            message: error instanceof Error ? error.message : String(error),
          })
        }
      }

      // 放大和标点也会重建实例。仅在这次离屏重编译读到的包内容相同时保留旧图。
      if (
        trigger === 'manual' ||
        failures.length ||
        !isEqual((await previous)?.files, effectPackage.files)
      ) {
        updateVersion()
      }
      return { directoryId, compiledItemIds, failures }
    })()

    this.recompilePromises.set(directoryId, recompilePromise)
    try {
      return await recompilePromise
    } finally {
      if (this.recompilePromises.get(directoryId) === recompilePromise) {
        this.recompilePromises.delete(directoryId)
      }
    }
  }

  disposeItem(itemId: string): void {
    const instance = this.instances.get(itemId)
    if (instance) void instance.dispose()
    this.instances.delete(itemId)
    this.failedInstances.delete(itemId)
    this.instancePromises.delete(itemId)
  }

  dispose(): void {
    for (const instance of this.instances.values()) {
      void instance.dispose()
    }
    this.instances.clear()
    this.instancePromises.clear()
    this.failedInstances.clear()
    this.packageCache.clear()
    this.recompilePromises.clear()
  }

  private async compileItem(
    item: CustomEffectTimelineItemData,
    effectPackage?: CustomEffectPackage,
  ): Promise<CustomEffectInstance> {
    const pending = this.instancePromises.get(item.id)
    if (pending) return pending

    const instancePromise = (async () => {
      item.timelineStatus = 'loading'
      item.runtime.error = undefined
      try {
        const packageContent = effectPackage ?? (await this.loadPackage(item.effectDirectoryId))
        // 先写槽位参数名再编译：编译失败时项会进 error（不参与接管），但 key 仍然是这条包的事实。
        item.runtime.slotParamKeys = getCustomEffectSlotParamKeys(packageContent.config.params)
        item.runtime.subjectTrackParamKeys = getSubjectTrackParamKeys(packageContent.config.params)
        const instance = new CustomEffectInstance(this.gl, packageContent)
        try {
          await instance.ensureCompiled()
        } catch (error) {
          // GLSL 编译失败时，先前已链接的 Program 与 Lua 实例仍需释放。
          await instance.dispose().catch((disposeError) => {
            console.error(`[custom-effect] 释放编译失败的实例时出错: ${item.id}`, disposeError)
          })
          throw error
        }
        this.instances.set(item.id, instance)
        this.failedInstances.delete(item.id)
        item.runtime.effectInstance = instance
        item.timelineStatus = 'ready'
        return instance
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.failedInstances.set(item.id, message)
        item.runtime.effectInstance = undefined
        item.timelineStatus = 'error'
        item.runtime.error = message
        throw error
      }
    })()

    this.instancePromises.set(item.id, instancePromise)
    try {
      return await instancePromise
    } finally {
      if (this.instancePromises.get(item.id) === instancePromise) {
        this.instancePromises.delete(item.id)
      }
    }
  }

  private invalidatePackage(directoryId: string): void {
    this.packageCache.delete(directoryId)
    for (const [itemId, instance] of this.instances) {
      if (instance.effectPackage.directoryId !== directoryId) continue
      void instance.dispose()
      this.instances.delete(itemId)
      this.failedInstances.delete(itemId)
      this.instancePromises.delete(itemId)
    }
  }

  private loadPackage(directoryId: string): Promise<CustomEffectPackage> {
    const cached = this.packageCache.get(directoryId)
    if (cached) return cached

    const pending = customEffectPackageRepository.readPackage(directoryId)
    this.packageCache.set(directoryId, pending)
    pending.catch(() => {
      if (this.packageCache.get(directoryId) === pending) {
        this.packageCache.delete(directoryId)
      }
    })
    return pending
  }
}

import type {
  CustomEffectPackage,
  CustomEffectRenderRequest,
  CustomEffectTimelineItemData,
} from './types'
import { CustomEffectInstance } from './CustomEffectInstance'
import { customEffectPackageRepository } from './packageRepository'

interface PackageCacheEntry {
  version: string
  promise: Promise<CustomEffectPackage>
}

interface FailedInstance {
  version: string
  message: string
}

/**
 * 效果包级缓存和效果项实例注册表。
 *
 * 包缓存按目录树/资产版本失效；同一效果包被多个时间轴项引用时共享包组装结果，
 * 但每个时间轴项仍创建独立 CustomEffectInstance。
 */
const PACKAGE_VERSION_CACHE_MS = 250

export class CustomEffectRegistry {
  private readonly packageCache = new Map<string, PackageCacheEntry>()
  private readonly instances = new Map<string, CustomEffectInstance>()
  private readonly instanceVersions = new Map<string, string>()
  private readonly instancePromises = new Map<string, Promise<CustomEffectInstance>>()
  private readonly failedInstances = new Map<string, FailedInstance>()
  private readonly packageVersionCache = new Map<string, { version: string; computedAt: number }>()

  constructor(private readonly gl: WebGL2RenderingContext) {}

  async ensureInstance(item: CustomEffectTimelineItemData): Promise<CustomEffectInstance> {
    const version = this.readPackageVersion(item.effectDirectoryId)
    const existing = this.instances.get(item.id)
    if (existing) {
      if (this.instanceVersions.get(item.id) === version) return existing
      await existing.dispose()
      this.instances.delete(item.id)
      this.instanceVersions.delete(item.id)
      item.runtime.effectInstance = undefined
    }

    const pending = this.instancePromises.get(item.id)
    if (pending) return pending

    const failed = this.failedInstances.get(item.id)
    if (failed?.version === version) {
      throw new Error(failed.message)
    }

    const instancePromise = (async () => {
      const effectPackage = await this.loadPackage(item.effectDirectoryId, version)
      const instance = new CustomEffectInstance(this.gl, effectPackage)
      await instance.ensureCompiled()
      this.instances.set(item.id, instance)
      this.instanceVersions.set(item.id, version)
      this.failedInstances.delete(item.id)
      item.runtime.effectInstance = instance
      return instance
    })()

    this.instancePromises.set(item.id, instancePromise)
    try {
      return await instancePromise
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.failedInstances.set(item.id, { version, message })
      throw error
    } finally {
      if (this.instancePromises.get(item.id) === instancePromise) {
        this.instancePromises.delete(item.id)
      }
    }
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

  invalidatePackage(directoryId: string): void {
    this.packageCache.delete(directoryId)
    this.packageVersionCache.delete(directoryId)
    for (const [itemId, instance] of this.instances) {
      if (instance.effectPackage.directoryId !== directoryId) continue
      void instance.dispose()
      this.instances.delete(itemId)
      this.instanceVersions.delete(itemId)
      this.failedInstances.delete(itemId)
    }
  }

  disposeItem(itemId: string): void {
    const instance = this.instances.get(itemId)
    if (instance) void instance.dispose()
    this.instances.delete(itemId)
    this.instanceVersions.delete(itemId)
    this.instancePromises.delete(itemId)
    this.failedInstances.delete(itemId)
  }

  dispose(): void {
    for (const instance of this.instances.values()) {
      void instance.dispose()
    }
    this.instances.clear()
    this.instanceVersions.clear()
    this.instancePromises.clear()
    this.failedInstances.clear()
    this.packageCache.clear()
    this.packageVersionCache.clear()
  }

  getPackageVersion(directoryId: string): string {
    return this.readPackageVersion(directoryId)
  }

  private readPackageVersion(directoryId: string): string {
    const cached = this.packageVersionCache.get(directoryId)
    if (cached && Date.now() - cached.computedAt < PACKAGE_VERSION_CACHE_MS) {
      return cached.version
    }

    let version: string
    try {
      version = customEffectPackageRepository.getPackageVersion(directoryId)
    } catch (error) {
      version = `unavailable:${error instanceof Error ? error.message : String(error)}`
    }
    this.packageVersionCache.set(directoryId, { version, computedAt: Date.now() })
    return version
  }
  private loadPackage(directoryId: string, version: string): Promise<CustomEffectPackage> {
    const cached = this.packageCache.get(directoryId)
    if (cached?.version === version) return cached.promise

    const pending = customEffectPackageRepository.readPackage(directoryId)
    this.packageCache.set(directoryId, { version, promise: pending })
    pending.catch(() => {
      if (this.packageCache.get(directoryId)?.promise === pending) {
        this.packageCache.delete(directoryId)
      }
    })
    return pending
  }
}

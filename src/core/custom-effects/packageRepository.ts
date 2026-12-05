import {
  assembleEffectPackage,
  computeCustomEffectPackageVersion,
  type CustomEffectDirectorySource,
} from './packageFromDirectory'
import type { CustomEffectPackage } from './types'

let directorySource: CustomEffectDirectorySource | null = null

/**
 * 由 unifiedStore 在模块装配完成后注入目录、资产和文本正文访问能力。
 *
 * 仓储保持无全局 store 依赖，避免自定义效果模块与 unifiedStore 形成循环引用。
 */
export function configureCustomEffectPackageRepository(source: CustomEffectDirectorySource): void {
  directorySource = source
}

export function resetCustomEffectPackageRepository(): void {
  directorySource = null
}

function requireDirectorySource(): CustomEffectDirectorySource {
  if (!directorySource) {
    throw new Error('自定义效果目录源尚未初始化')
  }
  return directorySource
}

export const customEffectPackageRepository = {
  /** 从虚拟目录树逐文件组装效果包。 */
  async readPackage(directoryId: string): Promise<CustomEffectPackage> {
    return assembleEffectPackage(directoryId, requireDirectorySource())
  },

  /** 返回目录树与资产元数据版本，用于效果实例缓存失效。 */
  getPackageVersion(directoryId: string): string {
    return computeCustomEffectPackageVersion(directoryId, requireDirectorySource())
  },

  /** 供测试或工程切换时清理装配依赖。 */
  reset(): void {
    resetCustomEffectPackageRepository()
  },
}

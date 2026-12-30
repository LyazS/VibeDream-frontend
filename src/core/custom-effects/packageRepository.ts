import {
  assembleEffectPackage,
  readCustomEffectConfig,
  type CustomEffectDirectorySource,
} from './packageFromDirectory'
import type { CustomEffectConfig, CustomEffectPackage } from './types'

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

function requireDirectorySource(signal?: AbortSignal): CustomEffectDirectorySource {
  if (!directorySource) {
    throw new Error('自定义效果目录源尚未初始化')
  }
  if (!signal) return directorySource
  const source = directorySource
  return {
    ...source,
    readPackageFile(assetId) {
      signal.throwIfAborted()
      return source.readPackageFile(assetId, signal)
    },
  }
}

export const customEffectPackageRepository = {
  /** 从虚拟目录树逐文件组装效果包。 */
  async readPackage(directoryId: string, signal?: AbortSignal): Promise<CustomEffectPackage> {
    return assembleEffectPackage(directoryId, requireDirectorySource(signal))
  },

  /** 只读取并校验 config.json，不加载清单内的 JavaScript、Shader 或图片正文。 */
  async readConfig(directoryId: string, signal?: AbortSignal): Promise<CustomEffectConfig> {
    const source = requireDirectorySource(signal)
    return readCustomEffectConfig(directoryId, source)
  },

  /** 供测试或工程切换时清理装配依赖。 */
  reset(): void {
    resetCustomEffectPackageRepository()
  },
}

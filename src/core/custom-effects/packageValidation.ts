import type { CustomEffectPackage } from './types'

/** 判断包内 Lua 是否声明了宿主主屏输入和输出。用于拖入效果轨道前的快速校验。 */
export function validatePackageHostIo(effectPackage: CustomEffectPackage): void {
  const luaSources = Object.entries(effectPackage.files)
    .filter(([path, content]) => path.endsWith('.lua') && typeof content === 'string')
    .map(([, content]) => content as string)
    .join('\n')

  if (!/externalTexture\s*\(\s*["']MAIN_INPUT["']\s*\)/.test(luaSources)) {
    throw new Error('效果包必须通过 externalTexture("MAIN_INPUT") 读取主屏输入')
  }
  if (!/outputTarget\s*\(\s*\)/.test(luaSources)) {
    throw new Error('效果包必须通过 outputTarget() 获取主屏输出')
  }
}

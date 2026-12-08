import type { CustomEffectParamDefinition } from './types'

/**
 * 纹理槽位（`texture` 参数）的纯计算工具。
 *
 * 槽位值是时间轴片段 id，渲染时由宿主解析成 external texture。这里只做与时间轴无关的
 * 归一化和命名约束，便于单测和其他模块复用；「id 是否指向存在的 video/image 片段」
 * 属于时间轴上下文校验，放在渲染前解析与拖放入口。
 */

/** 未绑定槽位的值。 */
export const CUSTOM_EFFECT_SLOT_UNBOUND = ''

/** 宿主保留的 external texture 名，不能被槽位参数占用。 */
export const CUSTOM_EFFECT_RESERVED_TEXTURE_NAMES = ['MAIN_INPUT'] as const

/** 宿主内部资源统一使用 `__` 前缀，例如 `__effect_*`、`__custom_effect_output__`。 */
const HOST_RESERVED_TEXTURE_PREFIX = '__'

/** 槽位参数名会直接成为 external texture 名，因此不能占用宿主命名空间。 */
export function isReservedExternalTextureName(key: string): boolean {
  return (
    (CUSTOM_EFFECT_RESERVED_TEXTURE_NAMES as readonly string[]).includes(key) ||
    key.startsWith(HOST_RESERVED_TEXTURE_PREFIX)
  )
}

export function isCustomEffectTextureParam(
  definition: CustomEffectParamDefinition | undefined,
): boolean {
  return definition?.type === 'texture'
}

/** 按声明顺序返回 config.json 中所有槽位参数名。 */
export function getCustomEffectSlotParamKeys(
  params: Record<string, CustomEffectParamDefinition> | undefined,
): string[] {
  if (!params) return []
  return Object.entries(params)
    .filter(([, definition]) => isCustomEffectTextureParam(definition))
    .map(([key]) => key)
}

/** 槽位值：空串、缺失、非字符串都视为未绑定。 */
export function normalizeCustomEffectSlotValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

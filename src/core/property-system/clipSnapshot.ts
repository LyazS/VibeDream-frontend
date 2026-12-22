import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { CustomEffectParamDefinition } from '@/core/custom-effects/types'
import { coerceCustomEffectParamValue } from '@/core/custom-effects/config'

function roundNumeric(value: number) {
  return Number(value.toFixed(2))
}

export function readClipGroup(item: UnifiedTimelineItemData, groupId: 'visual' | 'audio') {
  const config = item.baseRenderConfig
  if (groupId === 'visual' && 'visual' in config) {
    const { x, y, width, height, rotation, blendIntensity, blendMode, proportionalScale } =
      config.visual
    return {
      position: { x: roundNumeric(x), y: roundNumeric(y) },
      size: { width: roundNumeric(width), height: roundNumeric(height) },
      rotation: roundNumeric(rotation),
      blendIntensity: roundNumeric(blendIntensity),
      blendMode,
      proportionalScale,
    }
  }

  if (groupId === 'audio' && 'audio' in config) {
    return { volume: roundNumeric(config.audio.volume), isMuted: config.audio.isMuted }
  }
}

/**
 * 按效果包 config.json 的定义解析一份完整的效果参数。
 *
 * 存储值先按定义纠偏（范围、精度、枚举），缺失时回落到定义默认值；
 * config.json 已删除但片段上仍有存储值的参数原样保留，避免整份回写时静默丢数据。
 */
export function resolveEffectParams(
  definitions: Record<string, CustomEffectParamDefinition>,
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {}

  for (const [key, definition] of Object.entries(definitions)) {
    const coerced = coerceCustomEffectParamValue(definition, raw?.[key])
    resolved[key] =
      coerced ?? (definition.type === 'subjectTrack' ? null : (definition.default ?? ''))
  }

  for (const [key, value] of Object.entries(raw ?? {})) {
    if (!(key in resolved)) resolved[key] = value
  }

  return resolved
}

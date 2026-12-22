import { getCurrentGroupValue } from '@/core/animation/engine'
import { TimelineItemQueries } from '@/core/timelineitem/queries'
import type { UnifiedTimelineItemData } from '@/core/timelineitem/model/timelineItem'
import type { CustomEffectParamDefinition } from '@/core/custom-effects/types'
import { coerceCustomEffectParamValue } from '@/core/custom-effects/config'

function roundNumeric(value: number) {
  return Number(value.toFixed(2))
}

export function sampleClipGroup(
  item: UnifiedTimelineItemData,
  groupId: 'visual' | 'audio',
  frame?: number,
) {
  if (groupId === 'visual') {
    const resolved = TimelineItemQueries.getResolvedRenderConfig(item)
    if (!('visual' in resolved)) return
    const animatedPosition =
      frame !== undefined ? getCurrentGroupValue(item, frame, 'visual.position') : null
    const animatedSize =
      frame !== undefined ? getCurrentGroupValue(item, frame, 'visual.size') : null
    const animatedRotation =
      frame !== undefined ? getCurrentGroupValue(item, frame, 'visual.rotation') : null
    const animatedBlendIntensity =
      frame !== undefined ? getCurrentGroupValue(item, frame, 'visual.blendIntensity') : null
    return {
      position: {
        x: roundNumeric(animatedPosition?.x ?? resolved.visual.x),
        y: roundNumeric(animatedPosition?.y ?? resolved.visual.y),
      },
      size: {
        width: roundNumeric(animatedSize?.width ?? resolved.visual.width),
        height: roundNumeric(animatedSize?.height ?? resolved.visual.height),
      },
      rotation: roundNumeric(animatedRotation?.rotation ?? resolved.visual.rotation),
      blendIntensity: roundNumeric(
        animatedBlendIntensity?.blendIntensity ?? resolved.visual.blendIntensity,
      ),
      blendMode: resolved.visual.blendMode,
      proportionalScale: resolved.visual.proportionalScale,
    }
  }

  if (groupId === 'audio') {
    const resolved = TimelineItemQueries.getResolvedRenderConfig(item)
    if (!('audio' in resolved)) return
    const animatedVolume =
      frame !== undefined ? getCurrentGroupValue(item, frame, 'audio.volume') : null
    return {
      volume: roundNumeric(animatedVolume?.volume ?? resolved.audio.volume),
      isMuted: resolved.audio.isMuted,
    }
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

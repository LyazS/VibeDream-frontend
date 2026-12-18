import type { UnifiedTimeRange } from '@/core/types/timeRange'
import type { SubjectMask } from './mask'
export interface SubjectMaskBinding {
  maskId: string
  enabled: boolean
  invert?: boolean
  featherPx?: number
  expandPx?: number
}

export function normalizeBinding(binding: SubjectMaskBinding): SubjectMaskBinding {
  const { maskId, enabled, invert, featherPx = 0, expandPx = 0 } = binding
  if (
    typeof maskId !== 'string' ||
    !/^[\w-]+$/.test(maskId) ||
    typeof enabled !== 'boolean' ||
    (invert !== undefined && typeof invert !== 'boolean') ||
    !Number.isInteger(featherPx) ||
    featherPx < 0 ||
    featherPx > 64 ||
    !Number.isInteger(expandPx) ||
    Math.abs(expandPx) > 64
  )
    throw Error('片段蒙版设置无效')
  return {
    maskId,
    enabled,
    ...(invert ? { invert } : {}),
    ...(featherPx ? { featherPx } : {}),
    ...(expandPx ? { expandPx } : {}),
  }
}

export function sourceFrameAt(range: Readonly<UnifiedTimeRange>, t: number) {
  const { timelineStartTime, timelineEndTime, clipStartTime, clipEndTime } = range
  return (
    clipStartTime +
    Math.floor(
      ((t - timelineStartTime) * (clipEndTime - clipStartTime)) /
        (timelineEndTime - timelineStartTime),
    )
  )
}

export function maskIndex(
  range: Readonly<UnifiedTimeRange>,
  image: boolean,
  t: number,
  mask: SubjectMask,
) {
  const source = image ? 0 : sourceFrameAt(range, t)
  return source >= mask.startFrame && source < mask.endFrame ? source - mask.startFrame : null
}

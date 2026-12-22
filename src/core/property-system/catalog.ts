import type { MediaType } from '@/core/mediaitem'
import type { AudioProps, VisualProps } from '@/core/timelineitem/model/render'

export type ClipPropertyGroupId = 'visual' | 'audio'

export const CLIP_PROPERTY_GROUP_SUPPORT = {
  video: ['visual', 'audio'],
  image: ['visual'],
  audio: ['audio'],
} as const satisfies Record<MediaType, readonly ClipPropertyGroupId[]>

export function getSupportedClipPropertyGroups(
  mediaType: MediaType,
): readonly ClipPropertyGroupId[] {
  return CLIP_PROPERTY_GROUP_SUPPORT[mediaType]
}

type ClipPropertyField =
  | { groupId: 'visual'; field: keyof VisualProps }
  | { groupId: 'audio'; field: keyof AudioProps }

export const CLIP_PROPERTY_FIELDS = {
  'visual.position.x': { groupId: 'visual', field: 'x' },
  'visual.position.y': { groupId: 'visual', field: 'y' },
  'visual.size.width': { groupId: 'visual', field: 'width' },
  'visual.size.height': { groupId: 'visual', field: 'height' },
  'visual.rotation': { groupId: 'visual', field: 'rotation' },
  'visual.blendIntensity': { groupId: 'visual', field: 'blendIntensity' },
  'visual.blendMode': { groupId: 'visual', field: 'blendMode' },
  'visual.proportionalScale': { groupId: 'visual', field: 'proportionalScale' },
  'audio.volume': { groupId: 'audio', field: 'volume' },
  'audio.isMuted': { groupId: 'audio', field: 'isMuted' },
} as const satisfies Record<string, ClipPropertyField>

export type ClipPropertyPath = keyof typeof CLIP_PROPERTY_FIELDS

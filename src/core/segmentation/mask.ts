export type MaskPrompt =
  | { frame: number; kind: 'keep' | 'exclude'; x: number; y: number }
  | { frame: number; kind: 'box'; x0: number; y0: number; x1: number; y1: number }

export interface SubjectMask {
  id: string
  name: string
  type: 'portrait' | 'object'
  startFrame: number
  endFrame: number
  dataHash: string
  prompts?: MaskPrompt[]
}

function normalized(n: number) {
  return Number.isFinite(n) && n >= 0 && n <= 1
}

function validPrompt(p: MaskPrompt, mask: Omit<SubjectMask, 'dataHash'>) {
  if (!p || !Number.isSafeInteger(p.frame) || p.frame < mask.startFrame || p.frame >= mask.endFrame)
    return false
  if (p.kind === 'box')
    return [p.x0, p.y0, p.x1, p.y1].every(normalized) && p.x0 < p.x1 && p.y0 < p.y1
  return (p.kind === 'keep' || p.kind === 'exclude') && normalized(p.x) && normalized(p.y)
}

export function validateSubjectMasks(
  value: unknown,
  mediaType: unknown,
): asserts value is SubjectMask[] | undefined {
  if (value === undefined) return
  if (!Array.isArray(value) || (mediaType !== 'video' && mediaType !== 'image'))
    throw new Error('无效的主体蒙版列表')
  const ids = new Set<string>()
  for (const mask of value as SubjectMask[]) {
    validateMaskDescriptor(mask, mediaType)
    if (
      ids.has(mask.id) ||
      typeof mask.dataHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(mask.dataHash)
    )
      throw new Error('蒙版 ID 重复或数据哈希无效')
    ids.add(mask.id)
  }
}

export function validateMaskDescriptor(
  mask: Omit<SubjectMask, 'dataHash'>,
  mediaType: 'image' | 'video',
) {
  if (
    !mask ||
    typeof mask.id !== 'string' ||
    !/^[a-zA-Z0-9_-]+$/.test(mask.id) ||
    typeof mask.name !== 'string' ||
    !mask.name.trim() ||
    !Number.isSafeInteger(mask.startFrame) ||
    !Number.isSafeInteger(mask.endFrame) ||
    mask.startFrame < 0 ||
    mask.endFrame <= mask.startFrame ||
    (mediaType === 'image' && (mask.startFrame !== 0 || mask.endFrame !== 1)) ||
    (mask.type !== 'portrait' && mask.type !== 'object') ||
    (mask.prompts !== undefined &&
      (mask.type !== 'object' ||
        !Array.isArray(mask.prompts) ||
        !mask.prompts.every((p) => validPrompt(p, mask)))) ||
    Object.keys(mask).some(
      (key) =>
        !['id', 'name', 'type', 'startFrame', 'endFrame', 'dataHash', 'prompts'].includes(key),
    )
  )
    throw new Error('无效或不支持的主体蒙版')
}

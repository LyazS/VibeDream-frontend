export const timecode = {
  type: 'string',
  pattern: '^\\d{2}:[0-5]\\d:[0-5]\\d\\+[0-2]\\d$',
}

export const imageId = {
  type: 'string',
  pattern: '^\\S+$',
  description: '当前会话已提交的观察图 imageId，逐字复制。不能使用用户附件 ID 或文件路径。',
}

export function pixels(length: number, description: string) {
  return {
    type: 'array',
    items: { type: 'integer', minimum: 0 },
    minItems: length,
    maxItems: length,
    description,
  }
}

export const box = pixels(
  4,
  '原始完整画面的 [左,上,右,下] 整数像素，左上为原点。0≤左<右≤W，0≤上<下≤H。可超出旧框。',
)

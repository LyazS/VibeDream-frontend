import type { ModelTool } from '../../transport/AgentClient'

const boundary = {
  type: 'string',
  pattern: '^\\d{2}:[0-5]\\d:[0-5]\\d\\+[0-2]\\d$',
}

/** @deprecated 仅供旧模式兼容。PTC 请用 clip.resize。 */
export const resizeEffectDefinition: ModelTool = {
  name: 'resize_effect',
  description:
    '一次调整自定义效果在工程中的作用区间 [start, end)。至少传一侧，省略的边界保持原值。时间码为 HH:MM:SS+FF（30 fps）。起点重设局部帧 0，末个有效帧进度为 1。返回 clipId、before 和 after，同轨重叠仍执行并返回 warning、overlapClipIds。整体移动用 move_clip，媒体裁剪用 trim_clip。',
  parameters: {
    type: 'object',
    properties: {
      clipId: {
        type: 'string',
        minLength: 1,
        description: 'read_tracks 返回的 custom-effect 项的 itemId。',
      },
      start: { ...boundary, description: '新的开始时间（包含）。' },
      end: { ...boundary, description: '新的结束时间（不包含）。' },
    },
    required: ['clipId'],
    minProperties: 2,
    additionalProperties: false,
  },
}

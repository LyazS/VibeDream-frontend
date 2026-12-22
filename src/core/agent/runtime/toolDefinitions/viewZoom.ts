import type { ModelTool } from '../../transport/AgentClient'
import { box, imageId, timecode } from '../visualParameters'

/** @deprecated 仅供旧模式兼容。PTC 请用 cv.crop、cv.resize 和 show。 */
export const viewZoomDefinition: ModelTool = {
  name: 'view_zoom',
  description:
    '只读查看原画面局部。拼图必须用 at 精确选择 frames 中的一格，box 按该格对应的完整帧填写，取整帧用 [0,0,W,H]。单幅图禁止 at。返回带原始坐标标尺的新单幅图和新 imageId，框内已有的标记保留原形状和实际颜色。等待结果后再引用新 ID。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      imageId,
      box,
      at: { ...timecode, description: '仅拼图必填，精确复制一个实绘时间码。' },
    },
    required: ['imageId', 'box'],
  },
}

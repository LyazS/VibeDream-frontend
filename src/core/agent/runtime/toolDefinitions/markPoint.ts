import type { ModelTool } from '../../transport/AgentClient'
import { MARK_COLORS, MARK_SHAPES } from '../../constants/visual'
import { box, imageId, pixels } from '../visualParameters'

/** @deprecated 仅供旧模式兼容。PTC 请用 cv.line、cv.circle 和 show。 */
export const markPointDefinition: ModelTool = {
  name: 'mark_point',
  description:
    '只读校准单幅图中的一个点。拼图先用 view_zoom 选帧。从干净原图提取 box 并画一个镂空标记，返回新 imageId、绝对点、实际形状和颜色。请目视检查，必要时引用新 ID 调整位置或样式。仅时间轴返回中心坐标 canvasPosition 和全屏 shaderUV。不会修改工程。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      imageId,
      box,
      point: pixels(2, '完整画面的整数像素 [x,y]，左≤x<右，上≤y<下。放大后仍按完整画面填写。'),
      shape: {
        type: 'string',
        enum: MARK_SHAPES,
        description:
          '默认 crosshair 十字准星。可选 circle 圆环、diamond 菱形、corners 四角框。各形状的中心均为 point。',
      },
      color: {
        type: 'string',
        enum: ['auto', ...MARK_COLORS],
        description: '默认 auto，根据落点附近画面选取对比色。可指定固定颜色。标记始终有反差描边。',
      },
    },
    required: ['imageId', 'box', 'point'],
  },
}

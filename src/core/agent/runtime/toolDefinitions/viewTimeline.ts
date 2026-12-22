import {
  AGENT_VIEW_DEFAULT_FRAME_COUNT,
  AGENT_VIEW_MAX_FRAME_COUNT,
  AGENT_VIEW_MIN_FRAME_COUNT,
} from '../../constants/visual'
import type { ModelTool } from '../../transport/AgentClient'
import { timecode } from '../visualParameters'

const viewOptionProperties = {
  at: { ...timecode, description: '查看单帧的时间轴绝对时间。' },
  timeRange: {
    type: 'object',
    additionalProperties: false,
    description: '半开时间范围 [start, end)，等距采样时间轴最终画面。',
    properties: {
      start: { ...timecode, description: '采样起点，包含这一帧。' },
      end: { ...timecode, description: '采样终点，不包含这一帧。' },
      frameCount: {
        type: 'integer',
        minimum: AGENT_VIEW_MIN_FRAME_COUNT,
        maximum: AGENT_VIEW_MAX_FRAME_COUNT,
        description: `采样帧数，省略时默认为 ${AGENT_VIEW_DEFAULT_FRAME_COUNT}；不是输出图片数量。`,
      },
    },
    required: ['start', 'end'],
  },
}

function viewTimelineParameters() {
  return {
    type: 'object',
    additionalProperties: false,
    properties: viewOptionProperties,
    oneOf: [{ required: ['at'] }, { required: ['timeRange'] }],
  }
}

/** @deprecated 仅供旧模式兼容。PTC 请用 media.readVisual(media.TIMELINE, frame) 和 show。 */
export const viewTimelineDefinition: ModelTool = {
  name: 'view_timeline',
  description: `What It Does
-------------
查看当前工程时间轴的最终合成画面，包含可见轨道、动画、滤镜和转场。每次调用只观察一个时间点或时间段。

Use When
---------
- 用户需要检查剪辑后的最终视觉结果
- 需要确认多轨叠加、动画、滤镜或转场的实际效果
- 需要在修改时间轴后验证合成画面

Do NOT Use When
---------------
- 需要查看源文件的原始画面时，应使用 view_media
- 需要读取轨道、clip 或属性结构时，应使用 list_tracks、read_tracks 或 read_item

Input Semantics
---------------
- 每次调用只观察一个时间点或时间段，不带 source；时间使用时间轴绝对时间。
- 必须选择 at 或 timeRange，不能同时提供。
- at 返回一张单帧图；timeRange 返回一张带时间轴时间码的 contact sheet，范围默认采样 ${AGENT_VIEW_DEFAULT_FRAME_COUNT} 帧，允许 ${AGENT_VIEW_MIN_FRAME_COUNT}～${AGENT_VIEW_MAX_FRAME_COUNT} 帧。
- 时间码为 HH:MM:SS+FF，固定 30 FPS，timeRange 为半开区间 [start,end)。
- 时间轴截帧会重新编译预览效果和离屏实例。效果包内容有变化时，旧合成图的 imageId 会过期。
- 所有帧来自同一份固定工程快照。播放头、播放状态、资产库文件和时间轴保持原样。

Returns
-------
- 返回一张完整画面或拼图，紧随的说明给出 imageId 和原始尺寸 sizePx。单帧标尺使用原始像素。
- 拼图说明列出实际绘制的时间码 frames。放大或选帧请等结果提交后调用 view_zoom，单幅图可直接用 mark_point 校准位置。
- contact sheet 按行优先排列，每个画面下方标注时间轴绝对时间码，空白格没有时间码。

Limitations
-----------
范围观察是离散帧采样，不能据此声称完整观看了整个时间段。历史观察图片是当次固定快照，不会随之后的编辑更新。`,
  parameters: viewTimelineParameters(),
}

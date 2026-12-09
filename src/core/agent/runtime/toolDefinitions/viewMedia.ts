import {
  AGENT_VIEW_DEFAULT_FRAME_COUNT,
  AGENT_VIEW_MAX_FRAME_COUNT,
  AGENT_VIEW_MIN_FRAME_COUNT,
} from '../../constants/visual'
import type { ModelTool } from '../../transport/AgentClient'

const timecode = {
  type: 'string',
  pattern: '^\\d{2}:[0-5]\\d:[0-5]\\d\\+[0-2]\\d$',
  description: '时间码，格式 HH:MM:SS+FF，固定 30 FPS。',
}

const viewOptionProperties = {
  region: {
    type: 'object',
    additionalProperties: false,
    description: '相对于完整正常显示画面的归一化裁剪矩形；左上角为原点，先裁剪再缩放。',
    properties: {
      x: { type: 'number', minimum: 0, maximum: 1, description: '左边界，范围 0～1。' },
      y: { type: 'number', minimum: 0, maximum: 1, description: '上边界，范围 0～1。' },
      width: { type: 'number', exclusiveMinimum: 0, maximum: 1, description: '裁剪宽度。' },
      height: { type: 'number', exclusiveMinimum: 0, maximum: 1, description: '裁剪高度。' },
    },
    required: ['x', 'y', 'width', 'height'],
  },
  at: { ...timecode, description: '查看单帧的源文件相对时间。' },
  timeRange: {
    type: 'object',
    additionalProperties: false,
    description: '半开时间范围 [start, end)，等距采样视频帧。',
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

const sourceSchema = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { const: 'attachment', description: '当前会话用户图片附件。' },
        attachmentId: {
          type: 'string',
          minLength: 1,
          pattern: '^\\S+$',
          description: '当前会话用户图片附件的完整 attachmentId，文件路径和临时 URL 均不适用。',
        },
      },
      required: ['kind', 'attachmentId'],
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { const: 'asset', description: '当前工程资产库中的图片或视频文件。' },
        path: {
          type: 'string',
          minLength: 1,
          pattern: '^/',
          description:
            '图片或视频文件的资产库绝对路径，如 /视频/开场.mp4。可从 glob_files、read_file 或 import_asset 获得。',
        },
      },
      required: ['kind', 'path'],
    },
  ],
  description: '观察来源。attachment 用会话附件 ID，asset 用资产库文件路径。',
}

function viewMediaParameters() {
  return {
    type: 'object',
    additionalProperties: false,
    properties: { source: sourceSchema, ...viewOptionProperties },
    required: ['source'],
    not: { required: ['at', 'timeRange'] },
  }
}

export const viewMediaDefinition: ModelTool = {
  name: 'view_media',
  description: `What It Does
-------------
查看当前会话引用的用户图片附件，或当前工程资产库中图片、视频文件的原始画面。每次调用只观察一个来源。

Use When
---------
- 用户需要确认源文件的原始画面，或查看视频中的某个时间段
- 需要在编辑前观察源文件

Do NOT Use When
---------------
- 需要查看滤镜、动画、转场或多轨叠加后的最终画面时，应使用 view_timeline
- 需要读取文件名、尺寸、时长或其他元数据时，应使用 read_file
- 需要把聊天图片加入资产库时，应使用 import_asset

Input Semantics
---------------
- 每次调用只接受一个 source。需要观察多个文件或片段时，分开调用本工具。
- source 必须选择 attachment 或 asset。attachment 用完整 attachmentId，asset 用资产库中文件的绝对路径。
- 静态图片不能提供 at 或 timeRange；视频必须提供其中一个，两者不能同时提供。
- 视频时间以源文件为准，不受时间轴裁切、移动和变速影响。
- at 返回一张单帧图；timeRange 返回一张带时间码的 contact sheet，范围默认采样 ${AGENT_VIEW_DEFAULT_FRAME_COUNT} 帧，允许 ${AGENT_VIEW_MIN_FRAME_COUNT}～${AGENT_VIEW_MAX_FRAME_COUNT} 帧。
- region 使用完整正常显示画面的归一化坐标，先裁剪再缩放；时间码为 HH:MM:SS+FF，固定 30 FPS，timeRange 为半开区间 [start,end)。
- 如果不知道视频时长，先用 read_file 查看文件说明。时间范围越界时，按错误中返回的有效时长重试。

Returns
-------
- 每次调用返回 1 张观察图，工具文本说明来源、时间范围、采样间隔、网格和裁剪区域。
- 观察画面以独立图片附件返回，图片 ID 仅用于引用本次观察，不能作为 insert_asset 的文件路径或 import_asset 的用户附件 ID。
- contact sheet 按行优先排列，每个画面下方标注采样时间码，空白格没有时间码。

Limitations
-----------
只读观察，不改变播放头、播放状态、资产库文件或时间轴。历史观察图片是当次调用的固定结果。离散采样不能据此声称完整观看了整段视频。`,
  parameters: viewMediaParameters(),
}

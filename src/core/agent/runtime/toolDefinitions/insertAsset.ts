import type { ModelTool } from '../../transport/AgentClient'

export const insertAssetDefinition: ModelTool = {
  name: 'insert_asset',
  description: `What It Does
-------------
把素材库中的媒体素材或自定义效果包按路径插入时间轴，返回时间轴片段 clipId（仅时间轴身份，素材侧只回路径）。

Use When
---------
- 用户要求把素材库里的视频、图片、音频或效果包放到某条轨道
- 已经把素材/效果包定位到路径，准备插入

Do NOT Use When
---------------
- 需要先把聊天图片加入素材库时，使用 import_asset
- 需要看画面时，使用 view_media
- 路径指向普通文件夹时，先用 glob_files 找到具体文件

Input Semantics
---------------
- path 是媒体文件路径或效果包目录路径。
- trackId 是目标轨道 ID（时间轴身份仍用 ID）。
- start 是时间轴插入位置，格式 HH:MM:SS+FF。
- clipStart / clipEnd 可选，仅媒体：源素材区间，必须成对出现。
- duration 可选，仅效果包：插入时长，默认 90 帧。
- video/image 只能进 video 轨道，audio 只能进 audio 轨道，效果包只能进 effect 轨道。

Returns
-------
{ tool, clipId, path, trackId, start, end, warning?, overlapClipIds? }
- 与同轨片段重叠只告警，仍执行插入。

Limitations
-----------
不导入素材；文本、字体、二进制与异常资产不能插入；不自动创建轨道。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '媒体素材文件路径，或效果包目录路径。',
      },
      trackId: {
        type: 'string',
        minLength: 1,
        description: '目标轨道 ID。',
      },
      start: {
        type: 'string',
        pattern: '^\\d{2}:[0-5]\\d:[0-5]\\d\\+[0-2]\\d$',
        description: '时间轴插入位置，格式 HH:MM:SS+FF（30 fps）。',
      },
      clipStart: {
        type: 'string',
        pattern: '^\\d{2}:[0-5]\\d:[0-5]\\d\\+[0-2]\\d$',
        description: '可选，仅媒体：源素材起始时间。',
      },
      clipEnd: {
        type: 'string',
        pattern: '^\\d{2}:[0-5]\\d:[0-5]\\d\\+[0-2]\\d$',
        description: '可选，仅媒体：源素材结束时间。',
      },
      duration: {
        type: 'string',
        pattern: '^\\d{2}:[0-5]\\d:[0-5]\\d\\+[0-2]\\d$',
        description: '可选，仅效果包：插入时长，默认 90 帧。',
      },
    },
    required: ['path', 'trackId', 'start'],
    additionalProperties: false,
  },
}

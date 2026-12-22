import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 timeline.insert。 */
export const insertAssetDefinition: ModelTool = {
  name: 'insert_asset',
  description: `What It Does
-------------
按资产库路径将媒体文件或自定义效果包插入时间轴。path 标识源文件或效果包目录，clipId 标识新建的时间轴片段。

Use When
---------
- 用户要求把资产库里的视频、图片、音频文件或效果包放到某条轨道
- 已定位媒体文件或效果包目录的路径，准备插入

Do NOT Use When
---------------
- 需要先把聊天图片加入资产库时，使用 import_asset
- 需要看画面时，使用 view_media
- 路径指向普通目录时，先用 glob_files 找到具体文件

Input Semantics
---------------
- path 是资产库中媒体文件或效果包目录的绝对路径。
- trackId 是目标轨道 ID（时间轴身份仍用 ID）。
- start 是时间轴插入位置，格式 HH:MM:SS+FF。
- clipStart / clipEnd 分别可选，仅用于指定媒体源文件内的时间范围。默认从文件开头到结尾。
- duration 可选，仅效果包：插入时长，默认 90 帧。
- video/image 只能进 video 轨道，audio 只能进 audio 轨道，效果包只能进 effect 轨道。

Returns
-------
{ tool, clipId, path, trackId, start, end, warning?, overlapClipIds? }
- 与同轨片段重叠只告警，仍执行插入。

Limitations
-----------
仅插入已有文件或效果包。文本文件、字体文件、二进制文件及异常文件无法插入。需要新轨道时先用 add_track。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '媒体文件或效果包目录在资产库中的绝对路径。',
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
        description: '可选，仅媒体文件。源文件内的起始时间，默认 00:00:00+00。',
      },
      clipEnd: {
        type: 'string',
        pattern: '^\\d{2}:[0-5]\\d:[0-5]\\d\\+[0-2]\\d$',
        description: '可选，仅媒体文件。源文件内的结束时间，默认文件结尾。',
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

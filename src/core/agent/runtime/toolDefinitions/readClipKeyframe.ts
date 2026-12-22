import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 keyframes.read。 */
export const readClipKeyframeDefinition: ModelTool = {
  name: 'read_clip_keyframe',
  description: `What It Does
-------------
在写入或修改关键帧前，先读取指定片段某个关键帧属性的当前状态。

Use When
---------
- 准备为 clip 写入、重写或局部修改关键帧动画
- 关键帧通道和 value 形态可用 read_file 读取 /__internal__/skills/clip-properties/SKILL.md 确认
- 需要先查看当前关键帧状态

Do NOT Use When
---------------
- 用户只要修改静态属性，应使用 update_item
- 需要先在轨道中定位目标片段时，应使用 read_tracks
- 只需查看资产库文件的正文或元数据时，应按路径使用 read_file

Returns
--------
{
  "tool": "read_clip_keyframe",
  "clipId": "<clipId>",                  // 时间轴片段 ID
  "mediaType": "<mediaType>",            // 片段类型
  "propertyId": "<propertyId>",          // 本次读取的可动画属性 ID
  "timelineRange": {                     // 该片段在时间轴上的时间范围
    "start": "<timecode>",
    "end": "<timecode>",
    "duration": "<timecode>"
  },
  "keyframes": [                         // 当前关键帧列表，按 time 升序
    {
      "time": "<timecode>",              // 时间轴绝对时间
      "relativeTime": "<timecode>",      // 相对片段起点的时间
      "position": "<position>",          // 在片段时长中的归一化位置
      "value": "<value>",                // 通道的当前关键帧值，按此形态构造编辑参数
      "easing": { "type": "linear" }     // 当前仅支持 linear
    }
  ]
}

{
  "tool": "read_clip_keyframe",
  "error": "<errorMessage>"
}

Limitations
-----------
每次读取一个关键帧通道，例如 visual.position。`,
  parameters: {
    type: 'object',
    properties: {
      clipId: {
        type: 'string',
        description:
          '媒体时间轴片段 ID（clipId），取自 read_tracks 或 read_item 返回的 itemId。自定义效果片段不支持关键帧工具。',
      },
      propertyId: {
        type: 'string',
        description:
          '可动画通道 ID，例如 visual.position。通道清单见 /__internal__/skills/clip-properties/SKILL.md。',
      },
    },
    required: ['clipId', 'propertyId'],
  },
}

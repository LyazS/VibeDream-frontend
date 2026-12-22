import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 clip.get。 */
export const readItemDefinition: ModelTool = {
  name: 'read_item',
  description: `What It Does
-------------
读取一个时间轴片段的结构化属性。媒体片段使用 visual、audio、timeline 属性组，自定义效果片段使用 timeline、effect 属性组。

Use When
---------
- 修改片段前，需要读取当前值作为 update_item 的 match 条件
- 媒体片段：读取 visual、audio 或 timeline 属性组
- 自定义效果片段：读取 timeline 或 effect 属性组，拿到效果包路径、当前参数值以及每个参数的类型约束
- 需要确认片段所在轨道、时间范围或源区间，再进行 move_clip、resize_effect、trim_clip 或 split_clip

Do Not Use When
---------------
- 需要先在轨道中定位片段时，应使用 read_tracks
- 需要按路径读取资产库文件的正文或元数据时，应使用 read_file
- 查询属性组、字段含义或可编辑范围时，用 read_file 读取 /__internal__/skills/clip-properties/SKILL.md

Returns
--------
媒体片段：
{
  "tool": "read_item",
  "itemId": "<clipId>",
  "itemType": "clip",
  "mediaType": "<mediaType>",
  "groups": {
    "visual": { "...": "..." },
    "audio": { "...": "..." },
    "timeline": { "...": "..." }
  }
}
自定义效果片段：
{
  "tool": "read_item",
  "itemId": "<clipId>",
  "itemType": "custom-effect",
  "effectDirectoryId": "<directoryId>",
  "groups": {
    "timeline": { "trackId": "...", "start": "...", "end": "...", "duration": "..." },
    "effect": {
      "effectDirectoryId": "...",
      "effectDirectoryPath": "/素材/效果/光晕",
      "params": { "<参数名>": "<当前值>" },
      "definitions": { "<参数名>": { "type": "number", "min": 0, "max": 1 } }
    }
  }
}
- itemId 是时间轴片段 ID（clipId）。视频或音频片段的 groups.timeline.mediaId 是其引用的源媒体文件的内部 ID，缺失时为 null。资产库文件使用路径定位。
- 视频的 groups.timeline.subjectTracks 提供与片段相交的已保存主体轨迹 id、name 和 reviewCount。
- 自定义效果片段没有 visual、audio 属性组。它的参数在 groups.effect.params 里，用 update_item 的 effect.<参数名> 路径修改；groups.effect.definitions 给出每个参数的类型与取值约束。

Limitations
-----------
读取多个属性组时，只要任一组无效或不受支持，整次读取就会失败。`,
  parameters: {
    type: 'object',
    properties: {
      itemId: {
        type: 'string',
        description: '要读取的时间轴片段 ID（clipId）。',
      },
      propertyGroups: {
        type: 'array',
        items: {
          type: 'string',
          enum: ['visual', 'audio', 'timeline', 'effect'],
        },
        minItems: 1,
        description:
          '要读取的属性组。媒体片段用 visual、audio、timeline；自定义效果片段用 timeline、effect。',
      },
    },
    required: ['itemId', 'propertyGroups'],
    additionalProperties: false,
  },
}

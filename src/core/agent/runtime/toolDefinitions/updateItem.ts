import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 clip.update。 */
export const updateItemDefinition: ModelTool = {
  name: 'update_item',
  description: `What It Does
-------------
按 match 条件更新一个时间轴片段的静态属性：媒体片段改 visual/audio 属性，自定义效果片段改 effect 参数。

Use When
---------
- 媒体片段：修改片段的位置、尺寸、旋转、透明度、混合模式、音量、静音等静态属性
- 自定义效果片段：修改效果包 config.json 声明的参数，路径写作 effect.<参数名>
- 已通过 read_item 读取目标片段的当前属性值，准备将其作为 match 条件
- 用 read_file 读取 /__internal__/skills/clip-properties/SKILL.md，确认属性路径、值类型和限制

Do Not Use When
---------------
- 需要改变片段的时间轴位置、所属轨道或源文件内的时间范围时，应使用对应的时间轴编辑工具
- 目标属性已被关键帧控制时，应使用关键帧工具
- 要改的是效果代码而不是参数值时，用 write_file / edit_file 改效果包源文件，再用 compile_effect 验证
- 没有 read_item 返回的当前属性值可作为 match 时

Examples
--------
媒体片段：
{
  "itemId": "clip_123",
  "match": { "visual.position.x": 0 },
  "apply": { "visual.position.x": 120 }
}
自定义效果片段：
{
  "itemId": "effect_7",
  "match": { "effect.strength": 0.5 },
  "apply": { "effect.strength": 0.8 }
}

Returns
--------
{
  "tool": "update_item",
  "itemId": "<itemId>",
  "itemType": "clip 或 custom-effect",
  "before": { "<属性路径>": "<旧值>" },
  "after": { "<属性路径>": "<新值>" },
  "changed": "<仅自定义效果片段：是否发生实际变化>"
}

Limitations
-----------
match 和 apply 必须使用相同的属性路径，且 match 的值必须与 read_item 返回的当前值一致。媒体片段只支持 visual/audio 静态属性；自定义效果片段只支持 effect.<参数名>，参数名必须存在于效果包 config.json，取值按定义的类型、范围、枚举校验，texture 参数的值必须是已存在的视频或图片片段 id，空串表示解除绑定。subjectTrack 使用 {clipId, subjectTrackId, positionSmoothing, sizeSmoothing} 绑定视频及轨迹，两项平滑强度必填，取 0–100 的整数，建议初值分别为 60 和 70。未选轨迹时省略 subjectTrackId，未绑定和清空均用 null。数值越界会被拒绝。`,
  parameters: {
    type: 'object',
    properties: {
      itemId: { type: 'string', description: '要修改的时间轴 clip ID。' },
      match: {
        type: 'object',
        description:
          '当前属性匹配条件，值必须来自 read_item。媒体片段用 visual.* / audio.*，自定义效果片段用 effect.<参数名>。',
      },
      apply: {
        type: 'object',
        description: '属性修改内容，键必须与 match 完全相同。自定义效果片段用 effect.<参数名>。',
      },
    },
    required: ['itemId', 'match', 'apply'],
    additionalProperties: false,
  },
}

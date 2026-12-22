import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 clip.remove。 */
export const removeItemDefinition: ModelTool = {
  name: 'remove_item',
  description: `What It Does
-------------
删除一个或多个时间轴片段，并作为撤销/重做操作提交。

Use When
---------
- 需要删除时间轴媒体片段或自定义效果片段

Do Not Use When
---------------
- 需要按路径删除资产库中的文件或目录时，应使用 delete
- 需要删除整条轨道时，应使用 remove_track

Returns
--------
{
  "tool": "remove_item",
  "removedItemIds": ["<itemId>"]
}

Limitations
-----------
itemIds 必须是来自 read_tracks 或用户明确提供的时间轴片段 ID 数组。媒体片段和自定义效果片段都支持删除。重复 ID 会自动去重。`,
  parameters: {
    type: 'object',
    properties: {
      itemIds: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        description: '要删除的时间轴片段 ID 数组，支持媒体片段和自定义效果片段。',
      },
    },
    required: ['itemIds'],
    additionalProperties: false,
  },
}

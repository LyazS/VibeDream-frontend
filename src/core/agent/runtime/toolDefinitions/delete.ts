import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.delete。 */
export const deleteDefinition: ModelTool = {
  name: 'delete',
  description: `What It Does
-------------
按路径删除资产库中的文件或目录。默认预检将删除的文件、目录及受影响的时间轴片段，设置 confirm=true 后执行删除。

Use When
---------
- 用户要求删除文件、空目录或整个目录
- 需要在删除前查看受影响的时间轴片段

Do NOT Use When
---------------
- 只是移除时间轴片段时，使用 remove_item
- 需要改名或移动时，使用 rename / move

Input Semantics
---------------
- path 是待删除文件或目录在资产库中的绝对路径。
- recursive 默认 false。删除非空目录必须显式设为 true。
- confirm 默认 false：只预检、不删除；true 才真正执行。
- 根目录不可删除。
- 删除文本文件或空目录可撤销。删除媒体文件、字体文件、二进制文件或递归删除目录不可撤销。
- 确认删除媒体文件时，引用该文件的时间轴片段也会删除，递归删除目录内的媒体文件时同样适用。
- 删除效果包目录会保留引用该包的效果片段，并返回 warning。

Returns
-------
预检：{ tool, path, confirmRequired: true, preview: { willDelete, directories, assets, timelineRefs: { count, items } } }
执行：{ tool, path, deleted: { path, kind }, undoable, deletedDirectories, deletedAssets, removedTimelineClips, warning? }

Limitations
-----------
预检以轨道名与时间码标识受影响的片段。明细最多返回 20 条，并提供总数。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '待删除文件或目录在资产库中的绝对路径。',
      },
      recursive: {
        type: 'boolean',
        description: '删除非空目录时必填 true，默认 false。',
      },
      confirm: {
        type: 'boolean',
        description: '默认 false 只预检；true 才真正删除。',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
}

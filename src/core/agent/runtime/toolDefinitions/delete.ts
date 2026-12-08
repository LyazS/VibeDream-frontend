import type { ModelTool } from '../../transport/AgentClient'

export const deleteDefinition: ModelTool = {
  name: 'delete',
  description: `What It Does
-------------
按路径删除素材库条目，分两步：默认只做预检，confirm=true 才真正执行。预检列出将删除的条目与被连带删除的时间轴片段（只给轨道名与时间码）。

Use When
---------
- 用户要求删除文件、空文件夹或整个文件夹
- 删除前需要先确认影响面（哪些时间轴片段会被连带删除）

Do NOT Use When
---------------
- 只是移除时间轴片段时，使用时间轴工具
- 需要改名或移动时，使用 rename / move

Input Semantics
---------------
- path 是待删除条目的绝对路径。
- recursive 默认 false；删除非空文件夹必须显式 true。
- confirm 默认 false：只预检、不删除；true 才真正执行。
- 根目录不可删除。
- 文本资产与空文件夹删除可撤销；媒体/字体/二进制/递归目录删除不可撤销。
- 删除效果包目录不会清理引用它的效果片段，结果会给 warning。

Returns
-------
预检：{ tool, path, confirmRequired: true, preview: { willDelete, directories, assets, timelineRefs: { count, items } } }
执行：{ tool, path, deleted: { path, kind }, undoable, deletedDirectories, deletedAssets, removedTimelineClips, warning? }

Limitations
-----------
预检明细最多 20 条，超出只给数量；不自动清理时间轴引用。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '待删除条目的绝对路径。',
      },
      recursive: {
        type: 'boolean',
        description: '删除非空文件夹时必填 true，默认 false。',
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

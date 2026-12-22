import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.move。 */
export const renameDefinition: ModelTool = {
  name: 'rename',
  description: `What It Does
-------------
按路径重命名资产库中的文件或目录，只改名称，保留父目录，并写一条撤销历史。

Use When
---------
- 用户要求给媒体文件、文本文件、效果包目录或普通目录改名

Do NOT Use When
---------------
- 需要换目录时，使用 move
- 名称未变或目标名已被同级文件或目录占用时，先确认再调用

Input Semantics
---------------
- path 是待重命名文件或目录在资产库中的绝对路径。
- newName 是新名称。文本文件必须保留原扩展名，其他文件沿用自身格式，目录名不能含路径分隔符。
- 同级名称不区分大小写且不可重复。

Returns
-------
{ tool, path, previousPath, kind: 'file' | 'directory', historyDescription }
- path 是新路径，后续调用以它为准。

Limitations
-----------
根目录不可改名，一次只处理一个文件或目录。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '待重命名文件或目录在资产库中的绝对路径。',
      },
      newName: {
        type: 'string',
        minLength: 1,
        description: '新名称。文本文件必须保留原扩展名。',
      },
    },
    required: ['path', 'newName'],
    additionalProperties: false,
  },
}

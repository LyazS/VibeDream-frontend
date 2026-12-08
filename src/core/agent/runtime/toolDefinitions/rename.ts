import type { ModelTool } from '../../transport/AgentClient'

export const renameDefinition: ModelTool = {
  name: 'rename',
  description: `What It Does
-------------
按路径重命名素材库中的文件或文件夹，只改名称、不换父目录，并写一条撤销历史。

Use When
---------
- 用户要求给素材、文本文件、效果包目录或普通文件夹改名

Do NOT Use When
---------------
- 需要换目录时，使用 move
- 名称未变或目标名已被同级条目占用时，先确认再调用

Input Semantics
---------------
- path 是待重命名条目的绝对路径。
- newName 是新名称：文本资产必须保留原扩展名；其他资产沿用自身格式；文件夹不能含路径分隔符。
- 同级名称不区分大小写且不可重复。

Returns
-------
{ tool, path, previousPath, kind: 'file' | 'directory', historyDescription }
- path 是新路径，后续调用以它为准。

Limitations
-----------
根目录不可改名；一次只处理一个条目。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '待重命名文件或文件夹的绝对路径。',
      },
      newName: {
        type: 'string',
        minLength: 1,
        description: '新名称；文本资产必须保留原扩展名。',
      },
    },
    required: ['path', 'newName'],
    additionalProperties: false,
  },
}

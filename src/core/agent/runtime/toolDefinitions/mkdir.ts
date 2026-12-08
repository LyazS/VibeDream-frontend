import type { ModelTool } from '../../transport/AgentClient'

export const mkdirDefinition: ModelTool = {
  name: 'mkdir',
  description: `What It Does
-------------
按路径在素材库中创建普通文件夹，可选逐级创建缺失的父目录。写一条撤销历史。

Use When
---------
- 用户要求在某个素材库位置新建文件夹
- 写入文件前需要补齐不存在的父目录（parents=true）

Do NOT Use When
---------------
- 需要创建自定义效果包时，使用 create_custom_effect
- 目标已存在时不要重复创建；先使用 glob_files 查看

Input Semantics
---------------
- path 是新文件夹的完整绝对路径，例如 /视频/精选。
- parents 默认 false；true 时逐级创建缺失的父目录（相当于 mkdir -p）。
- 名称沿用素材库命名规则；同级不得重名，不自动编号。

Returns
-------
{ tool, path, createdDirectories: string[], historyDescription }
- path 与 createdDirectories 使用磁盘规范名称。

Limitations
-----------
只创建普通目录（base）；根目录不可创建；一次调用只处理一个路径。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '新文件夹的完整素材库路径。',
      },
      parents: {
        type: 'boolean',
        description: '是否逐级创建缺失的父目录，默认 false。',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
}

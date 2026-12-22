import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.move。 */
export const moveDefinition: ModelTool = {
  name: 'move',
  description: `What It Does
-------------
按路径将资产库中的 1–50 个文件或目录批量移动到目标目录，整批一次提交，只写一条撤销历史。任一校验失败则整批不落盘。

Use When
---------
- 用户要求将文件或目录（含效果包）移到另一目录

Do NOT Use When
---------------
- 只改名称时，使用 rename
- 目标目录不存在时，先用 mkdir

Input Semantics
---------------
- paths 是待移动文件及目录的资产库绝对路径数组，可以混排。
- targetDir 是目标目录在资产库中的绝对路径，必须已存在。
- 拒绝：移动到自身或后代、同批次同时移动父目录与其子项、重复路径、目标目录同名冲突。
- 返回与输入顺序一一对应的 from / to。

Returns
-------
{ tool, moved: [{ from, to }], historyDescription }

Limitations
-----------
整批失败不部分落盘；不自动创建目标目录。`,
  parameters: {
    type: 'object',
    properties: {
      paths: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        description: '待移动文件及目录的资产库绝对路径，可以混排。',
        items: { type: 'string', minLength: 1 },
      },
      targetDir: {
        type: 'string',
        minLength: 1,
        description: '目标目录在资产库中的绝对路径，必须已存在。',
      },
    },
    required: ['paths', 'targetDir'],
    additionalProperties: false,
  },
}

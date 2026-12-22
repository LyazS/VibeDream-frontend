import type { ModelTool } from '../../transport/AgentClient'

const expectProperty = {
  type: 'string',
  description: '可选守卫：目标行区间原文必须逐字包含该片段，用于防止行号漂移后改错位置。',
}

const editSchema = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { const: 'replace' },
        startLine: { type: 'integer', minimum: 1 },
        endLine: { type: 'integer', minimum: 1 },
        text: { type: 'string', description: '替换文本，可含多行。' },
        expect: expectProperty,
      },
      required: ['op', 'startLine', 'endLine', 'text'],
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { const: 'insert_before' },
        line: { type: 'integer', minimum: 1 },
        text: { type: 'string' },
        expect: expectProperty,
      },
      required: ['op', 'line', 'text'],
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { const: 'insert_after' },
        line: { type: 'integer', minimum: 1 },
        text: { type: 'string' },
        expect: expectProperty,
      },
      required: ['op', 'line', 'text'],
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { const: 'delete' },
        startLine: { type: 'integer', minimum: 1 },
        endLine: { type: 'integer', minimum: 1 },
        expect: expectProperty,
      },
      required: ['op', 'startLine', 'endLine'],
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { const: 'append' },
        text: { type: 'string' },
      },
      required: ['op', 'text'],
    },
  ],
}

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.readText 读取全文，修改后用 fs.writeText 写回。 */
export const editFileDefinition: ModelTool = {
  name: 'edit_file',
  description: `What It Does
-------------
按行锚点局部编辑一个文本文件或一张 SVG 图片的源码。SVG 修改后必须能解码，改动链接 SVG 会转为工程托管图片，外部原件保持不变。单次调用应用 1–20 条编辑，对当前正文应用编辑，只保存一次，返回 unified diff。

Use When
---------
- 只修改文本文件的少数行，例如替换一段、插入一行、删除几行或追加内容
- 需要防止行号漂移改错位置时，使用 expect 守卫

Do NOT Use When
---------------
- 整篇重写或新建文本文件时，使用 write_file
- 目标是 SVG 以外的媒体、字体或二进制文件时，改用 read_file 查看文件说明

Input Semantics
---------------
- path 必须是资产库中已存在的文本文件或 SVG 图片的绝对路径。需要检查原文时提供 expect。
- 行号 1-based，startLine ≤ endLine，范围必须落在 1..totalLines。
- edits 之间不得重叠或同行竞争；工具内部按行号降序应用。
- 保留文件原有换行风格与末尾是否有换行。
- 应用后与原文相同返回 no_change，不写盘。

Returns
-------
{ tool, path, revision, appliedEdits, beforeLines, afterLines, diff, historyDescription }
- diff 截断到 40 行。正文保存不进入工程撤销历史。

Limitations
-----------
单次单文件；不支持正则替换；正文上限沿用文本格式 1 MiB。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '资产库中已存在的文本文件或 SVG 图片的绝对路径。',
      },
      edits: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        description: '行锚点编辑列表，按行号降序应用；不得重叠。',
        items: editSchema,
      },
    },
    required: ['path', 'edits'],
    additionalProperties: false,
  },
}

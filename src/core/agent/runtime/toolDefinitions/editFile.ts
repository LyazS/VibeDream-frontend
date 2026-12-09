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

export const editFileDefinition: ModelTool = {
  name: 'edit_file',
  description: `What It Does
-------------
按行锚点局部编辑一个文本文件。单次调用应用 1–20 条编辑，只写一次盘、只校验一次 expectedRevision，返回 unified diff。

Use When
---------
- 只修改文本文件的少数行，例如替换一段、插入一行、删除几行或追加内容
- 需要防止行号漂移改错位置时，使用 expect 守卫

Do NOT Use When
---------------
- 整篇重写或新建文本文件时，使用 write_file
- 目标是媒体文件、字体文件、二进制文件或效果包图片时，改用 read_file 查看文件说明

Input Semantics
---------------
- path 必须是资产库中已存在的文本文件的绝对路径。expectedRevision 必填，来自最近一次 read_file。
- 行号 1-based，startLine ≤ endLine，范围必须落在 1..totalLines。
- edits 之间不得重叠或同行竞争；工具内部按行号降序应用。
- 保留文件原有换行风格与末尾是否有换行。
- 应用后与原文相同返回 no_change，不写盘。

Returns
-------
{ tool, path, revision, appliedEdits, beforeLines, afterLines, diff, historyDescription }
- diff 截断到 40 行；冲突返回 content_conflict 并附当前 revision / totalLines。

Limitations
-----------
单次单文件；不支持正则替换；正文上限沿用文本格式 1 MiB。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '资产库中已存在的文本文件的绝对路径。',
      },
      expectedRevision: {
        type: 'string',
        minLength: 1,
        description: '上一次 read_file 返回的 revision。',
      },
      edits: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        description: '行锚点编辑列表，按行号降序应用；不得重叠。',
        items: editSchema,
      },
    },
    required: ['path', 'expectedRevision', 'edits'],
    additionalProperties: false,
  },
}

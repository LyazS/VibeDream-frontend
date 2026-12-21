import type { ModelTool } from '../../transport/AgentClient'

export const writeFileDefinition: ModelTool = {
  name: 'write_file',
  description: `What It Does
-------------
按路径写入完整文本正文：目标不存在时新建文本文件，已存在时覆盖写。覆盖写必须提供 expectedRevision，不一致返回 content_conflict，不静默覆盖用户改动。

Use When
---------
- 新建 .md / .txt / .json / .js / .glsl / .vert / .frag / .svg 文本文件
- 需要整篇改写文本文件，包括自定义效果包内的 config.json、JavaScript 与着色器

Do NOT Use When
---------------
- 只改几行时，使用 edit_file（行锚点、返回 diff）
- 目标是不存在的父目录时，先用 mkdir
- 目标是媒体文件、字体文件、二进制文件或效果包图片时，改用 read_file 查看文件说明

Input Semantics
---------------
- path 是资产库中文件的绝对路径。文件已存在时覆盖，不存在时新建。
- 覆盖已有文本文件必须带 expectedRevision，来自最近一次 read_file 或上一次写入返回值。
- 新建要求父目录已存在；扩展名必须是 TEXT_FILE_EXTENSIONS 之一。
- 不做 JSON/JavaScript/效果包清单语法校验：写坏由属性面板、渲染或 compile_effect 呈现。

Returns
-------
{ tool, path, action: 'created' | 'updated', revision, byteLength, lineCount, historyDescription }
- 返回的 path 是磁盘规范名称，后续调用以它为准。

Limitations
-----------
单次正文上限 1 MiB；不支持二进制写入；不写 BOM、不做换行转换。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '资产库中文件的绝对路径。文件已存在则覆盖，不存在则新建文本文件。',
      },
      content: {
        type: 'string',
        description: '完整正文，允许空字符串。UTF-8 写入，不做换行转换。',
      },
      expectedRevision: {
        type: 'string',
        minLength: 1,
        description: '覆盖已有文本文件时必填，来自上次 read_file 返回的 revision。',
      },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
}

import type { ModelTool } from '../../transport/AgentClient'

export const globFilesDefinition: ModelTool = {
  name: 'glob_files',
  description: `What It Does
-------------
按 glob 模式在素材库里查找文件或文件夹，返回路径列表。支持从指定目录递归、按条目类型与资产族过滤，以及 limit 分页。

Use When
---------
- 不知道文件在哪里，按名称、扩展名或目录模式查找
- 逐层浏览素材库：pattern='*' 且 include='all' 等价于列出直接子项
- 需要列出某个效果包目录内的文件

Do NOT Use When
---------------
- 已知完整路径时，直接使用 read_file
- 需要按文件内容搜索时，使用 grep_files

Input Semantics
---------------
- pattern 必填：* 不跨 /，** 跨任意层级，? 匹配单字符，{a,b} 为分支；匹配目标是相对起点的路径，不区分大小写。
- path 是递归起点，默认 /。
- path 也可以是 /__internal__ 内部只读目录；这类条目带 internal=true，family 恒为 text。
- include 为 files / directories / all，默认 files。
- family 可选，按 text / media / font / binary 过滤文件。
- 效果包子树中的条目带 owner='custom-effect'。

Returns
-------
{ tool, root, pattern, entries: [{ path, kind, family?, bytes?, updatedAt?, owner? }], scannedDirectories, truncated, hint? }
- 结果按 path 字典序排序；超过 limit 返回前 limit 条并置 truncated=true。

Limitations
-----------
只读；不返回条目 ID；不扫描媒体字节。`,
  parameters: {
    type: 'object',
    properties: {
      pattern: {
        type: 'string',
        minLength: 1,
        description: 'glob 模式，例如 **/*.md、视频/*.mp4、*.{json,lua}。',
      },
      path: {
        type: 'string',
        minLength: 1,
        description: '递归起点目录，默认 /。',
      },
      include: {
        type: 'string',
        enum: ['files', 'directories', 'all'],
        description: '匹配文件、文件夹或全部，默认 files。',
      },
      family: {
        type: 'string',
        enum: ['text', 'media', 'font', 'binary'],
        description: '可选，按资产族过滤文件。',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 500,
        description: '最多返回条目数，默认 100。',
      },
    },
    required: ['pattern'],
    additionalProperties: false,
  },
}

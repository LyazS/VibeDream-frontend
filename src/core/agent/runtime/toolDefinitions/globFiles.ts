import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.glob。 */
export const globFilesDefinition: ModelTool = {
  name: 'glob_files',
  description: `What It Does
-------------
按 glob 模式在资产库中查找文件或目录，返回路径列表。支持从指定目录递归查找、按文件或目录筛选、按文件类别筛选，并限制返回条数。

Use When
---------
- 不知道文件在哪里，按名称、扩展名或目录模式查找
- 逐层浏览资产库：pattern='*' 且 include='all' 列出当前目录的直接子项
- 需要列出某个效果包目录内的文件

Do NOT Use When
---------------
- 已知完整文件路径并需要读取时，直接使用 read_file
- 需要按文件内容搜索时，使用 grep_files

Input Semantics
---------------
- pattern 必填：* 不跨 /，** 跨任意层级，? 匹配单字符，{a,b} 为分支；匹配目标是相对起点的路径，不区分大小写。
- path 是起点目录的绝对路径，默认 /（资产库根目录）。
- path 也可以指向 /__internal__ 内部只读目录。其中文件和目录带 internal=true，文件的 family 恒为 text。
- include 为 files / directories / all，默认 files。
- family 可选，按 text / media / font / binary 过滤文件。
- 效果包是特殊目录。效果包目录及其下的文件和目录带 owner='custom-effect'。

Returns
-------
{ tool, root, pattern, entries: [{ path, kind, family?, bytes?, updatedAt?, owner? }], scannedDirectories, truncated, hint? }
- 结果按 path 字典序排序。超过 limit 时置 truncated=true，并提示缩小 path 或使用更具体的 pattern。

Limitations
-----------
只读，返回路径供后续调用，不返回文件或目录 ID，也不扫描媒体文件字节。`,
  parameters: {
    type: 'object',
    properties: {
      pattern: {
        type: 'string',
        minLength: 1,
        description: 'glob 模式，例如 **/*.md、视频/*.mp4、*.{json,js}。',
      },
      path: {
        type: 'string',
        minLength: 1,
        description: '起点目录的绝对路径，默认 /。',
      },
      include: {
        type: 'string',
        enum: ['files', 'directories', 'all'],
        description: '匹配文件、目录或全部，默认 files。',
      },
      family: {
        type: 'string',
        enum: ['text', 'media', 'font', 'binary'],
        description: '可选，按文件类别筛选。',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 500,
        description: '最多返回的结果数，默认 100。',
      },
    },
    required: ['pattern'],
    additionalProperties: false,
  },
}

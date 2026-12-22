import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.readText 或 fs.stat。 */
export const readFileDefinition: ModelTool = {
  name: 'read_file',
  description: `What It Does
-------------
按资产库绝对路径读取文件。文本文件和 SVG 图片返回 UTF-8 正文与内容版本 revision，其他媒体文件、字体文件、二进制文件及异常文件返回即时生成的只读 Markdown 文档（Asset Doc v1）。支持按行分页。

Use When
---------
- 已知文件路径，需要查看文本正文、媒体元数据、字体/LUT 元数据或诊断信息
- 修改前读取当前正文，revision 仅表示本次快照
- 需要分页读取长文本或生成的文件说明

Do NOT Use When
---------------
- 不知道路径，需要按名称或扩展名查找时，先使用 glob_files
- 需要按文字内容搜索多个文件时，使用 grep_files
- 需要查看图片或视频画面时，使用 view_media
- 路径指向目录时，改用 glob_files 列出子项

Input Semantics
---------------
- path 必须是以 / 开头的资产库绝对路径，例如 /notes/分镜.md、/视频/开场.mp4。
- /__internal__/... 是只读内部技能目录，与资产库分开。支持分页读取，返回 internal=true，revision 恒为 null。写入工具不接受该前缀。
- offset 是 1-based 起始行，limit 是最多返回行数（1–2000，默认 200）。
- view='content' 返回正文或生成文档。view='meta' 只返回文件元数据，不含行内容。
- 生成文档每次即时生成、不落盘、不缓存；revision 恒为 null，另给 sourceUpdatedAt。

Returns
-------
{ tool, path, family, format, document, totalLines, offset, returnedLines, truncated, revision, sourceUpdatedAt?, byteLength, updatedAt, lines: [{ n, text }] }
- 超出末行返回空 lines 与 totalLines，不报错。
- 路径不存在返回 path_not_found；中间段是文件返回 path_invalid；目录返回 is_directory 并提示改用 glob_files。

Limitations
-----------
SVG 源码读取上限 1 MiB。其他媒体仅提供说明，不读取原始字节，也不提供媒体索引摘要或分镜。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '资产库中文件的绝对路径，例如 /notes/分镜.md 或 /视频/开场.mp4。',
      },
      offset: {
        type: 'integer',
        minimum: 1,
        description: '1-based 起始行，默认 1。',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 2000,
        description: '返回行数上限，默认 200。',
      },
      view: {
        type: 'string',
        enum: ['content', 'meta'],
        description: 'content 返回正文或生成文档，meta 只返回文件元数据。默认 content。',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
}

import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.grep。 */
export const grepFilesDefinition: ModelTool = {
  name: 'grep_files',
  description: `What It Does
-------------
在资产库中按正则逐行搜索：文本文件和 SVG 图片扫描正文，其他媒体文件、字体文件、二进制文件及异常文件扫描即时生成的 Markdown 文档。支持上下文行、大小写、三种输出模式和限额截断。

Use When
---------
- 按文字内容找文本文件，例如搜索“分镜”“TODO”
- 按元数据找文件，例如搜索文件名、mediaType、fontFamily、LUT 标题
- 需要输出命中文件列表或每个文件的命中数

Do NOT Use When
---------------
- 只有文件名线索、不知道内容时，使用 glob_files
- 需要查看图片或视频画面时，使用 view_media
- 需要在媒体文件字节里做二进制匹配时，本工具不支持

Input Semantics
---------------
- pattern 必填，JS 正则，长度上限 200；编译失败返回 invalid_pattern。
- path 是起点目录的绝对路径，默认 /（资产库根目录）。
- path 也可以是 /__internal__ 内部只读文档目录；这类结果带 internal=true，全部按 text 处理。
- include 为 text / media / all，默认 all。text 包括 SVG 源码。media 指扫描生成文档，也包括字体文件、二进制文件及异常文件的文档。
- outputMode 为 content / files_with_matches / count，默认 content。
- contextLines 0–3，仅 content 模式附加前后行；maxMatches 1–200，默认 50；timeoutMs 1000–15000，默认 8000。
- 限额：扫描文件 ≤ 2000、正文 ≤ 32 MiB、命中 ≤ maxMatches、总时长 ≤ timeoutMs；触顶置 truncated=true 并给 stopReason。

Returns
-------
{ tool, pattern, matchCount, matches: [{ path, source, line, text, context? }], files?, scanned: { files, bytes }, skipped: [{ path, reason }], truncated, stopReason? }
- source 为 text（磁盘正文）或 media-view（生成文档）。
- 结果按 path、line 排序，使用 path 定位文件，不返回文件 ID。

Limitations
-----------
不做语义检索，不支持二进制匹配。自定义效果包内的文本文件也可搜索。`,
  parameters: {
    type: 'object',
    properties: {
      pattern: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description: '正则表达式，长度不超过 200。',
      },
      path: {
        type: 'string',
        minLength: 1,
        description: '搜索起点目录的绝对路径，默认 /。',
      },
      include: {
        type: 'string',
        enum: ['text', 'media', 'all'],
        description: '扫描文本文件、生成文档或全部，默认 all。',
      },
      outputMode: {
        type: 'string',
        enum: ['content', 'files_with_matches', 'count'],
        description: '返回命中内容、文件列表或每个文件的命中数，默认 content。',
      },
      caseSensitive: {
        type: 'boolean',
        description: '是否区分大小写，默认 false。',
      },
      contextLines: {
        type: 'integer',
        minimum: 0,
        maximum: 3,
        description: 'content 模式下附加的前后行数，默认 0。',
      },
      maxMatches: {
        type: 'integer',
        minimum: 1,
        maximum: 200,
        description: '最多返回命中数，默认 50。',
      },
      timeoutMs: {
        type: 'integer',
        minimum: 1000,
        maximum: 15000,
        description: '扫描总时长上限，默认 8000 毫秒。',
      },
    },
    required: ['pattern'],
    additionalProperties: false,
  },
}

import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.write。 */
export const writeFileDefinition: ModelTool = {
  name: 'write_file',
  description: `What It Does
-------------
按路径新建或完整覆盖文本文件和 SVG 图片源码。整篇覆盖会替换读取后发生的其他修改，不能通过工程撤销恢复。

Use When
---------
- 新建 .md / .txt / .json / .js / .glsl / .vert / .frag 文本文件，或用完整的 SVG 源码创建 .svg 图片
- 需要整篇改写文本文件，包括自定义效果包内的 config.json、JavaScript 与着色器

Do NOT Use When
---------------
- 只改几行时，使用 edit_file（行锚点、返回 diff）
- 目标是不存在的父目录时，先用 mkdir
- 目标是 SVG 以外的媒体、字体或二进制文件时，改用 read_file 查看文件说明

Input Semantics
---------------
- path 是资产库中文件的绝对路径。文件已存在时覆盖，不存在时新建。
- 基于已有正文修改时先读取全文。
- 新建要求父目录已存在。SVG 必须能解码为图片，建议提供 xmlns、width 和 height。首次改动链接 SVG 时转为工程托管图片，外部原件保持不变。
- 不做 JSON/JavaScript/效果包清单语法校验：写坏由属性面板、渲染或 compile_effect 呈现。

Returns
-------
{ tool, path, action: 'created' | 'updated', revision, byteLength, lineCount, historyDescription }
- 返回的 path 是工程规范名称，后续调用以它为准。

Limitations
-----------
单次正文上限 1 MiB；不支持二进制写入；原样保留 BOM 和换行。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '资产库中文件的绝对路径。文件已存在则覆盖，不存在则新建文本文件或 SVG 图片。',
      },
      content: {
        type: 'string',
        description: '完整正文，SVG 必须是有效图片。UTF-8 写入，不做换行转换。',
      },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
}

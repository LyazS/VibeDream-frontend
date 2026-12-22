import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.importAttachment。 */
export const importAssetDefinition: ModelTool = {
  name: 'import_asset',
  description: `What It Does
-------------
把当前会话中用户发送的图片附件原图完整导入资产库，等待解码与落盘后返回文件路径。

Use When
---------
- 用户要求把聊天图片加入资产库
- 用户要求将聊天图片用于剪辑：先导入，再用返回路径调用 insert_asset

Do NOT Use When
---------------
- 用户仅要求查看、描述或讨论图片，无需导入
- 图片文件已在资产库中，先用 glob_files 查找已有路径

Input Semantics
---------------
- attachmentId 是当前会话用户图片附件的完整 ID，文件路径、内部 ID 和 URL 均不适用。
- targetDirPath 可选，为资产库中目标目录的绝对路径，默认 /。可以导入到效果包目录作为贴图。

Returns
-------
{ tool, path, mediaType, width, height }
- 导入只写入资产库。需要插入时间轴时，将返回的 path 传给 insert_asset。

Limitations
-----------
仅支持当前会话实际引用的用户图片附件。每次导入创建一个独立文件。`,
  parameters: {
    type: 'object',
    properties: {
      attachmentId: {
        type: 'string',
        minLength: 1,
        description: '当前会话用户图片附件的完整 ID。',
      },
      targetDirPath: {
        type: 'string',
        minLength: 1,
        description: '可选，目标目录在资产库中的绝对路径，默认 /。',
      },
    },
    required: ['attachmentId'],
    additionalProperties: false,
  },
}

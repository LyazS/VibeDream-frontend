import type { ModelTool } from '../../transport/AgentClient'

export const importAssetDefinition: ModelTool = {
  name: 'import_asset',
  description: `What It Does
-------------
把当前执行会话中用户发送的图片附件完整原图导入素材库，等待解码与落盘完成后返回素材路径。取代 import_attachment 的 ID 口径。

Use When
---------
- 用户要求把聊天图片加入素材库
- 用户要求将聊天图片用于剪辑：先导入，再用返回路径调用 insert_asset

Do NOT Use When
---------------
- 用户仅要求查看、描述或讨论图片，无需导入
- 素材已经在素材库中，应先用 glob_files 找到已有路径

Input Semantics
---------------
- attachmentId 是当前会话用户图片附件的完整 ID；不能用素材路径、mediaId 或 URL 代替。
- targetDirPath 可选，目标目录绝对路径，默认 /；允许导入效果包目录（贴图可用）。

Returns
-------
{ tool, path, mediaType, width, height }
- 只负责入库，不插时间轴；插入用 insert_asset + 返回路径。

Limitations
-----------
仅支持当前执行会话实际引用的用户图片附件；每次调用创建独立素材，不复用上次结果。`,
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
        description: '可选目标目录绝对路径，默认 /。',
      },
    },
    required: ['attachmentId'],
    additionalProperties: false,
  },
}

import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 fs.mkdir(path, { type: 'custom-effect' })。 */
export const createCustomEffectDefinition: ModelTool = {
  name: 'create_custom_effect',
  description: `What It Does
-------------
在资产库的指定目录下创建自定义效果包。效果包是特殊目录（custom-effect）。默认 blank 空白模板，仅写入 config.json、main.js 和全屏着色器并立即组装一次。需要示例内容时可选 parameter-demo、crossfade-transition 或 subject-spotlight。使用 JavaScript v3 的同步命名导出 setup 和 render。创建后可用 write_file 或 edit_file 修改包内源文件，用 compile_effect 验证。

Use When
---------
- 用户要求新建自定义效果、效果包或着色器效果
- 需要在效果包内编写 JavaScript、GLSL 或调整 config.json

Do NOT Use When
---------------
- 只需要普通目录时，使用 mkdir
- 只需要修改已有效果包时，直接使用 write_file / edit_file

Input Semantics
---------------
- parentPath 是资产库中用于存放效果包的父目录绝对路径，必须已存在。
- name 是效果包目录名；同级不得重名。
- presetId 可选，blank（默认，空白包）、parameter-demo（参数与媒体文件演示）、crossfade-transition（转场模板）或 subject-spotlight（主体聚光）。
- 不允许在另一个效果包内部再创建效果包。

Returns
-------
{ tool, path, presetId, createdFiles: string[], historyDescription }
- createdFiles 是包内相对路径，例如 config.json、main.js、shaders/effect.frag；空白包只有这 4 个文本文件，不含图片、LUT 或预设参数。

Limitations
-----------
创建时按预设原子写入；组装失败会回滚目录并返回错误。之后写入不做效果专用校验。`,
  parameters: {
    type: 'object',
    properties: {
      parentPath: {
        type: 'string',
        minLength: 1,
        description: '资产库中用于存放效果包的父目录绝对路径，必须已存在。',
      },
      name: {
        type: 'string',
        minLength: 1,
        description: '效果包目录名，同级不得重名。',
      },
      presetId: {
        type: 'string',
        enum: ['blank', 'parameter-demo', 'crossfade-transition', 'subject-spotlight'],
        description: '预设模板，默认 blank（空白包）。',
      },
    },
    required: ['parentPath', 'name'],
    additionalProperties: false,
  },
}

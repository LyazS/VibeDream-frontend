import type { ModelTool } from '../../transport/AgentClient'

/** @deprecated 仅供旧模式兼容。PTC 请用 effects.compile。 */
export const compileEffectDefinition: ModelTool = {
  name: 'compile_effect',
  description: `What It Does
-------------
强制重新编译一个自定义效果包，并把编译失败信息原样返回，方便写完脚本后立刻知道哪一行出错。它不参与写路径、不做写入前校验，也不会阻止写工具落盘。

Use When
---------
- 用 write_file 或 edit_file 修改效果包内的 config.json、JavaScript 或着色器源文件后验证
- 需要查看效果包组装或编译的具体报错

Do NOT Use When
---------------
- 需要新建效果包时，使用 create_custom_effect
- 路径不是 custom-effect 目录时，本工具返回 not_an_effect_package

Input Semantics
---------------
- path 是效果包在资产库中的绝对路径，必须指向包的根目录（custom-effect）。

Returns
-------
{ tool, path, compiledItemCount, failures: [{ message }], compileSkipped }
- failures 去重且不含片段 ID / 目录 ID。
- 渲染器未就绪时返回 compileSkipped: "renderer_not_ready"。

Limitations
-----------
只编译时间轴上已有实例。compiledItemCount 为 0 或 compileSkipped 非空时不能声称已验证。编译成功后需另行预览或截帧检查 render 和画面。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '效果包根目录在资产库中的绝对路径。',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
}

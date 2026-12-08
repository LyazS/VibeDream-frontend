import type { ModelTool } from '../../transport/AgentClient'

export const compileEffectDefinition: ModelTool = {
  name: 'compile_effect',
  description: `What It Does
-------------
强制重新编译一个自定义效果包，并把编译失败信息原样返回，方便写完脚本后立刻知道哪一行出错。它不参与写路径、不做写入前校验，也不会阻止写工具落盘。

Use When
---------
- 用 write_file / edit_file 改完效果包的 config.json、Lua 或着色器后验证
- 需要查看效果包组装或编译的具体报错

Do NOT Use When
---------------
- 需要新建效果包时，使用 create_custom_effect
- 路径不是 custom-effect 目录时，本工具返回 not_an_effect_package

Input Semantics
---------------
- path 是效果包根目录的绝对路径，必须指向 custom-effect 目录。

Returns
-------
{ tool, path, compiledItemCount, failures: [{ message }], compileSkipped }
- failures 去重且不含片段 ID / 目录 ID。
- 渲染器未就绪时返回 compileSkipped: "renderer_not_ready"。

Limitations
-----------
只触发编译，不修改素材或时间轴；不调用时，时间轴渲染同样会报错。`,
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        minLength: 1,
        description: '效果包根目录的绝对路径。',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
}

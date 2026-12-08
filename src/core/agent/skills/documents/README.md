# 内部目录（仅 Agent 可见）

`/__internal__/` 是 LightCut 提供给剪辑 Agent 的内部只读目录，不属于素材库：

- 不出现在素材区界面，也不会写进工程文件，不参与保存、导出和撤销历史。
- 只读：`mkdir`、`rename`、`move`、`delete`、`write_file`、`edit_file` 一律返回 `internal_read_only`。
- 只能按路径读取：`read_file`（正文分页）、`glob_files`（枚举）、`grep_files`（检索）。
- `read_file` 对内部文件的返回里 `revision` 为 `null`、带 `internal: true`，不能拿来做写入的 `expectedRevision`。

## 目录结构

```text
/__internal__/
├── README.md
└── skills/
    └── lua/
        └── SKILL.md
```

## 技能清单

| 路径 | 内容 | 何时读取 |
| --- | --- | --- |
| `/__internal__/skills/lua/SKILL.md` | 自定义效果包的 `config.json`、Lua 生命周期、`render_graph` API、着色器约定、常见报错 | 新建或修改效果包里的 `.lua` / `.frag` / `.vert` 之前 |

## 用法

- 枚举：`glob_files`，`path: "/__internal__"`、`pattern: "**"`、`include: "all"`。
- 读取：`read_file` 传绝对路径；文档较长时用 `offset` / `limit` 分页。
- 检索：`grep_files`，`path: "/__internal__/skills"` 加关键词，例如 `render_graph`。
- 技能只是文档，不是可执行插件：读完按文档写效果包，再用 `compile_effect` 验证编译。

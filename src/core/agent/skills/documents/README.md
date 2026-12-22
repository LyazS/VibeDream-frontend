# 内部目录（仅 Agent 可见）

`/__internal__/` 是 LightCut 提供给剪辑 Agent 的只读文档目录。

- 从资产库根目录 `/` 浏览时，只会看到资产库中的目录和文件。内部文档通过 `/__internal__/` 下的路径读取。
- 只读：`mkdir`、`rename`、`move`、`delete`、`write_file`、`edit_file` 一律返回 `internal_read_only`。
- 只能按路径读取：`read_file`（正文分页）、`glob_files`（枚举）、`grep_files`（检索）。
- `read_file` 对内部文件的返回里 `revision` 为 `null`、带 `internal: true`，仅供读取。

## 目录结构

```text
/__internal__/
├── README.md
└── skills/
    ├── clip-properties/
    │   └── SKILL.md
    └── custom-effect-js/
        └── SKILL.md
```

## 技能清单

| 路径 | 内容 | 何时读取 |
| --- | --- | --- |
| `/__internal__/skills/custom-effect-js/SKILL.md` | 自定义效果包的 `config.json`、QuickJS 模块与生命周期、`rg` API、着色器约定、常见报错 | 新建或修改效果包里的 `.js` / `.frag` / `.vert` 之前 |
| `/__internal__/skills/clip-properties/SKILL.md` | 片段属性组、静态路径与取值约束 | 查询片段属性含义，或准备修改静态属性时 |

## 用法

- 枚举：`glob_files`，`path: "/__internal__"`、`pattern: "**"`、`include: "all"`。
- 读取：`read_file` 传绝对路径；文档较长时用 `offset` / `limit` 分页。
- 检索：`grep_files`，`path: "/__internal__/skills"` 加关键词，例如 `QuickJS`。
- 技能文档提供对应操作的参数规则和示例。当前 PTC 在 `run_js` 中通过 `print(help("effect-js"))` 查阅独立的效果包指南，修改后用 `effects.compile` 重新编译已有实例。

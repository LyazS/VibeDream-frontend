# 内部文档

`/__internal__/` 是编辑器随应用提供的只读文档树。搜索工程根目录 `/` 时不会看到这些文件。内部文档不能修改，也不能作为脚本执行。

## PTC 技能索引

| 路径 | 何时读取 |
| --- | --- |
| `/__internal__/skills/segmentation/SKILL.md` | 抠像、去背景、选择指定主体、生成和修复视频蒙版 |
| `/__internal__/skills/segmentation/multi-subject.md` | 多主体分离、交叉遮挡与身份核对 |
| `/__internal__/skills/segmentation/troubleshooting.md` | 空帧、漂移、错选、超时或内存不足 |
| `/__internal__/skills/custom-effect-js/SKILL.md` | 自定义效果包的清单、QuickJS 模块、着色器和纹理 |
| `/__internal__/skills/clip-properties/SKILL.md` | 片段静态属性和效果参数 |

在 `run_js` 中按需执行以下查询。每次只输出需要的部分。

```js
const path = '/__internal__/skills'
print(fs.glob('**/SKILL.md', { path }))
print(fs.grep('遮挡', { path, outputMode: 'files_with_matches' }))
print(fs.readText(path + '/segmentation/SKILL.md').content)
```

`fs.readText` 支持按行传入 `offset`（从 1 开始）和 `limit`，内部文档的 `revision` 为 null。技能说明操作步骤，可用接口以当前 `help()` 为准。PTC 的 `/__internal__/sdk/README.md` 与 `help("all")` 一致。

旧工具模式可用 `glob_files`、`grep_files`、`read_file` 访问技能文件。PTC 脚本示例只适用于提供 `run_js` 的环境。

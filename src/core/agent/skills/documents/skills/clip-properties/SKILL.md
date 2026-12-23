# 时间轴片段属性

## PTC 模式（run_js）

用 `timeline.clips()` 定位 ID，再用 `clip.get(id)` 读取原始快照。读取用嵌套字段，更新用点分路径。媒体的字段约束见下方静态属性表。下次修改使用返回的新快照，遇到冲突先重读。

```js
const c = clip.get(options.clipId, { groups: ['visual'] })
print(c.visual.position.x)
const updated = clip.update(c, { 'visual.position.x': 120 })
print(updated.visual.position.x)
```

效果片段用 `clip.get(id, { groups: ['effect'] })`。从 `c.effect.definitions` 确认参数名和范围，从 `c.effect.params` 读取当前值。若定义了 strength，可用 `clip.update(c, { 'effect.strength': 0.8 })`。纹理参数填视频或图片片段 ID，空串解除绑定。片段时间和轨道用 `clip.move`、`clip.resize` 和 `clip.split` 操作。

## 旧工具模式（仅无 run_js 时使用）

先用 `read_tracks` 定位时间轴片段 ID。用 `read_item` 查询片段当前的属性值，用 `update_item` 修改静态属性。需要随时间变化的视觉效果时，使用自定义效果包。

### 读取当前属性

`read_item` 接收 `itemId` 和 `propertyGroups`。按片段类型选择属性组。

| 片段类型 | 可读属性组 |
| --- | --- |
| `video` | `visual`、`audio`、`timeline` |
| `image` | `visual`、`timeline` |
| `audio` | `audio`、`timeline` |
| `custom-effect` | `timeline`、`effect` |

`visual` 和 `audio` 返回整段共用的静态属性。

`timeline` 提供轨道、起止和时长，视频和音频片段还返回对应源文件的时间区间。时间范围和轨道由 `move_clip`、`trim_clip`、`split_clip` 等时间轴工具修改。

`split_clip` 的 `timeBase` 必填。`source` 使用原文件绝对时间（`clipStart` 至 `clipEnd` 之间），可直接使用 `detect_scenes` 的 `splitTimes`。`timeline` 使用工程绝对时间（`start` 至 `end` 之间）。两种坐标都排除首尾，图片仅支持 `timeline`。

### 静态属性

`update_item` 的 `match` 和 `apply` 使用相同的点分叶子路径。从 `read_item` 的 `groups` 中提取当前值填入 `match`，把目标值填入 `apply`。例如 `groups.visual.position.x` 对应 `visual.position.x`。

| 路径 | 值和限制 |
| --- | --- |
| `visual.position.x`、`visual.position.y` | 有限数字。画布中心为原点，右和上为正，单位为像素 |
| `visual.size.width`、`visual.size.height` | 大于 0 的有限数字，单位为像素 |
| `visual.rotation` | 有限数字，单位为度 |
| `visual.blendIntensity` | `0` 到 `1`，含边界 |
| `visual.blendMode` | 下列混合模式字符串之一 |
| `visual.proportionalScale` | 布尔值，控制等比缩放 |
| `audio.volume` | `0` 到 `1`，含边界。`0.5` 表示 50% |
| `audio.isMuted` | 布尔值 |

混合模式包括 `normal`、`color-dodge`、`linear-burn`、`hard-light`、`multiply`、`color-burn`、`overlay`、`lighten`、`darken`、`soft-light` 和 `screen`。

等比缩放开启时，只在同一次调用中显式修改宽度或高度中的一个，另一项按当前宽高比计算。`match` 失败后，用 `read_item` 重新读取当前值再决定如何编辑。

将片段的水平位置从 `0` 改为 `120` 像素时，可按实际读取结果构造调用。

```json
{
  "itemId": "clip_123",
  "match": { "visual.position.x": 0 },
  "apply": { "visual.position.x": 120 }
}
```

### 自定义效果片段参数

自定义效果片段（返回值为 `itemType: "custom-effect"`）没有 `visual` 和 `audio` 属性组。它只有 `timeline` 和 `effect` 两个可读属性组：

- `timeline` 返回 `trackId`、`start`、`end`、`duration`。用 `move_clip` 整体移动或换轨，用 `resize_effect` 一次调整 start 和/或 end。效果不支持素材裁剪和切分。
- `effect` 返回 `effectDirectoryId`、`effectDirectoryPath`（效果包在资产库中的路径）、`params`（当前参数值）和 `definitions`（`config.json` 中每个参数的类型与约束）。

用 `update_item` 修改效果参数，路径写作 `effect.<参数名>`，参数名必须出现在 `groups.effect.definitions` 中。一次写入会按定义把缺失的参数补成默认值。

```json
{
  "itemId": "effect_7",
  "match": { "effect.strength": 0.5 },
  "apply": { "effect.strength": 0.8 }
}
```

取值按 `definitions` 校验：`number` 和 `angle` 必须落在 `min` 到 `max` 之间，越界直接拒绝而不是静默截断，`precision` 决定保留位数；`boolean` 必须是布尔值；`enum` 必须是 `options` 中的某个值；`text` 必须是字符串；`texture` 是纹理槽位，值是另一个视频或图片片段的 id，空串表示解除绑定，不能指向效果片段自身。


返回值中的 `changed` 表示这次调用是否真的改变了参数，`before` 和 `after` 以 `effect.<参数名>` 为键。要改的是效果代码本身（`config.json`、`main.js`、着色器）而不是参数值时，用 `write_file` 或 `edit_file` 修改 `effectDirectoryPath` 下的文件，再用 `compile_effect` 验证。

# 时间轴片段属性

用 `timeline.clips()` 定位 ID，再用 `clip.get(id)` 读取原始快照。读取用嵌套字段，更新用点分路径。媒体的字段约束见下方静态属性表。下次修改使用返回的新快照，遇到冲突先重读。

```js
const c = clip.get(options.clipId, { groups: ['visual'] })
outputText(c.visual.position.x)
const updated = clip.update(c, { 'visual.position.x': 120 })
outputText(updated.visual.position.x)
```

效果片段用 `clip.get(id, { groups: ['effect'] })`。从 `c.effect.definitions` 确认参数名和范围，从 `c.effect.params` 读取当前值。若定义了 strength，可用 `clip.update(c, { 'effect.strength': 0.8 })`。纹理参数填视频或图片片段 ID，空串解除绑定。片段时间和轨道用 `clip.move`、`clip.resize` 和 `clip.split` 操作。

| 片段类型 | 可读属性组 |
| --- | --- |
| `video` | `visual`、`audio`、`timeline` |
| `image` | `visual`、`timeline` |
| `audio` | `audio`、`timeline` |
| `custom-effect` | `timeline`、`effect` |

## 静态属性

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

等比缩放开启时，只在同一次调用中显式修改宽度或高度中的一个，另一项按当前宽高比计算。`match` 失败后，用 `clip.get(id)` 重新读取当前值再决定如何编辑。

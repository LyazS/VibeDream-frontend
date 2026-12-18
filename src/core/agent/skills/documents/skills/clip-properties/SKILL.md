# 时间轴片段属性与关键帧

先用 `read_tracks` 定位时间轴片段 ID。用 `read_item` 查询片段当前的属性值，用 `update_item` 修改静态属性。修改动画前，用 `read_clip_keyframe` 读取目标通道和当前关键帧。

## 读取当前属性

`read_item` 接收 `itemId` 和 `propertyGroups`。按片段类型选择属性组。

| 片段类型 | 可读属性组 |
| --- | --- |
| `video` | `visual`、`audio`、`timeline` |
| `image` | `visual`、`timeline` |
| `audio` | `audio`、`timeline` |
| `custom-effect` | `timeline`、`effect` |

`visual` 和 `audio` 返回采样时刻的值，包含关键帧动画的影响。`sampleTime` 使用 30 fps 的时间轴绝对时间码 `HH:MM:SS+FF`，省略时使用当前播放头。采样超出片段范围时按最近边界取值，返回的 `sampleTime` 回显请求时间。

`timeline` 提供轨道、起止和时长，视频和音频片段还返回对应源文件的时间区间。时间范围和轨道由 `move_clip`、`trim_clip`、`split_clip` 等时间轴工具修改。

`split_clip` 的 `timeBase` 必填。`source` 使用原文件绝对时间（`clipStart` 至 `clipEnd` 之间），可直接使用 `detect_scenes` 的 `splitTimes`。`timeline` 使用工程绝对时间（`start` 至 `end` 之间）。两种坐标都排除首尾，图片仅支持 `timeline`。

## 静态属性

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

等比缩放开启时，只在同一次调用中显式修改宽度或高度中的一个，另一项按当前宽高比计算。目标属性由关键帧控制时，改用关键帧工具。`match` 失败后，用 `read_item` 重新读取当前值再决定如何编辑。

将片段的水平位置从 `0` 改为 `120` 像素时，可按实际读取结果构造调用。

```json
{
  "itemId": "clip_123",
  "match": { "visual.position.x": 0 },
  "apply": { "visual.position.x": 120 }
}
```

## 自定义效果片段参数

自定义效果片段（返回值为 `itemType: "custom-effect"`）没有 `visual` 和 `audio` 属性组，也没有关键帧通道。它只有 `timeline` 和 `effect` 两个可读属性组：

- `timeline` 返回 `trackId`、`start`、`end`、`duration`。用 `move_clip` 整体移动或换轨，用 `resize_effect` 一次调整 start 和/或 end。效果不支持素材裁剪和切分。
- `effect` 返回 `effectDirectoryId`、`effectDirectoryPath`（效果包在资产库中的路径）、`params`（当前参数值）和 `definitions`（`config.json` 中每个参数的类型与约束）。

用 `update_item` 修改效果参数，路径写作 `effect.<参数名>`，参数名必须出现在 `groups.effect.definitions` 中。一次写入会按定义把缺失的参数补成默认值。`sampleTime` 对自定义效果片段无效。

```json
{
  "itemId": "effect_7",
  "match": { "effect.strength": 0.5 },
  "apply": { "effect.strength": 0.8 }
}
```

取值按 `definitions` 校验：`number` 和 `angle` 必须落在 `min` 到 `max` 之间，越界直接拒绝而不是静默截断，`precision` 决定保留位数；`boolean` 必须是布尔值；`enum` 必须是 `options` 中的某个值；`text` 必须是字符串；`texture` 是纹理槽位，值是另一个视频或图片片段的 id，空串表示解除绑定，不能指向效果片段自身。

`subjectTrack` 参数按整个对象读写。先对来源视频调用 `read_item`，从 `groups.timeline.subjectTracks` 选择与片段相交的轨迹。写入 `{"clipId":"clip_123","subjectTrackId":"track_7","positionSmoothing":60,"sizeSmoothing":70}`。两项平滑强度必填，取 0–100 的整数。更换来源时保留原强度，未选轨迹时省略 `subjectTrackId`。未绑定时 `match` 使用 `null`，移除时 `apply` 使用 `null`。

返回值中的 `changed` 表示这次调用是否真的改变了参数，`before` 和 `after` 以 `effect.<参数名>` 为键。要改的是效果代码本身（`config.json`、`main.lua`、着色器）而不是参数值时，用 `write_file` 或 `edit_file` 修改 `effectDirectoryPath` 下的文件，再用 `compile_effect` 验证。

## 关键帧属性

关键帧工具接收通道的 `propertyId`。位置与尺寸各有两个分量，编辑单个分量时，将另一个分量原样带入同一关键帧的 `value`。

| 静态路径 | 关键帧 `propertyId` | `value` 形态 |
| --- | --- | --- |
| `visual.position.x`、`visual.position.y` | `visual.position` | `{ "x": 0, "y": 30 }`，同时提供两个有限数字 |
| `visual.size.width`、`visual.size.height` | `visual.size` | `{ "width": 640, "height": 360 }`，同时提供宽和高 |
| `visual.rotation` | `visual.rotation` | 有限数字，例如 `15` |
| `visual.blendIntensity` | `visual.blendIntensity` | `0` 到 `1` 的数字，例如 `0.5` |
| `audio.volume` | `audio.volume` | `0` 到 `1` 的数字，例如 `0.5` |

关键帧通道适用的片段类型与其 `visual` 或 `audio` 属性组一致，自定义效果片段没有关键帧通道。混合模式、等比缩放开关和静音开关通过 `update_item` 编辑。

- `read_clip_keyframe` 返回按时间排序的关键帧。将 `time` 和原始 `value` 用于后续编辑。`time` 是时间轴绝对时间，`relativeTime` 是相对片段起点的时间。
- `write_clip_keyframe` 提供该通道编辑后的完整关键帧数组。工具按时间排序，同一时间的重复条目以最后一项为准。
- `patch_clip_keyframe` 用非空的 `match` 定义一个连续区间，提供该区间内的全部原关键帧，再用 `apply` 给出替换内容。用 `apply: []` 删除命中的关键帧。匹配失败时，重新读取该通道再编辑。
- 录入时间使用 30 fps 的绝对时间码，取值在片段起止时间内，含起止两端。`easing` 可省略，显式填写时使用 `{ "type": "linear" }`。

例如，读取到位置通道在 `00:00:02+00` 的值为 `{ "x": 0, "y": 30 }` 时，可用 `patch_clip_keyframe` 修改其水平位置。

```json
{
  "clipId": "clip_123",
  "propertyId": "visual.position",
  "match": [{ "time": "00:00:02+00", "value": { "x": 0, "y": 30 } }],
  "apply": [{ "time": "00:00:02+00", "value": { "x": 120, "y": 30 } }]
}
```

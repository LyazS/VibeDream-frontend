# Lua 使用文档（自定义效果包）

面向 LightCut 自定义效果包（`custom-effect` 目录）：改 `config.json`、写 `main.lua` 与 GLSL 着色器，用 `compile_effect` 验证。
读完本文应能独立完成一个效果包；不确定时先读现有包（例如 `/效果/城市霓虹`）的实际文件。

## 1. 包结构

```text
效果包目录/
├── config.json         # 唯一配置文件；宿主隐式加载，不要写进 files
├── main.lua            # config.entry 指向的 Lua 入口
├── shaders/
│   ├── fullscreen.vert
│   └── effect.frag
├── lib/                # 可选：require("lib.animation") 加载的包内 Lua 模块
└── assets/             # 可选：图片素材、.cube LUT
```

`config.json` 只认下面四个字段：

| 字段 | 约定 |
| --- | --- |
| `schemaVersion` | 固定 `2` |
| `entry` | Lua 入口，必须以 `.lua` 结尾且出现在 `files` 里 |
| `files` | 必填文件清单，包内相对路径；未声明的文件不会被读取。缺文件、空清单、重复路径、越界路径都直接报错 |
| `params` | 可选，参数 schema；新建效果片段时用 `default` 初始化 |

```json
{
  "schemaVersion": 2,
  "entry": "main.lua",
  "files": ["main.lua", "shaders/fullscreen.vert", "shaders/effect.frag"],
  "params": {
    "intensity": { "type": "number", "default": 1, "min": 0, "max": 2, "step": 0.05, "precision": 2 },
    "tint": { "type": "text", "default": "#22d3ee", "description": "十六进制颜色" },
    "invert": { "type": "boolean", "default": false },
    "mode": { "type": "enum", "default": "neon", "options": ["neon", "mono"] }
  }
}
```

### 参数类型

| `type` | `default` | 额外字段 |
| --- | --- | --- |
| `number` | 必填数字 | `min` / `max` / `step`（>0）/ `precision`（0–6）/ `unit` |
| `angle` | 必填数字，单位为度 | 同上；`unit` 默认 `°` |
| `boolean` | 必填布尔 | 无 |
| `enum` | 必填字符串，必须是 `options` 里的值 | `options`：非空数组，元素为字符串或 `{ value, label }` |
| `text` | 必填字符串 | 无 |
| `subjectTrack` | 必须省略 | 绑定时间轴视频的已保存主体轨迹，来源继续合成 |
| `texture` | 只能省略或空字符串 | 槽位参数：宿主把时间轴片段纹理注入同名 external texture |

- `min` / `max` / `step` / `precision` / `unit` 只对 `number` / `angle` 生效，写在其他类型上会报错。
- `params` 之外的字段（包类型、运行时、主屏资源名）由 `custom-effect` 格式固定，写了也不读。
- 新增包内文件后必须同步 `files`，否则运行时报 `... 未声明`。

## 2. Lua 生命周期

```lua
local rg = require("render_graph")

local mainInput = rg.externalTexture("MAIN_INPUT")
local output = rg.outputTarget()
local draw = output:addDrawCell("effect", {
  mesh = quad,
  program = "effect",
  textures = { u_input = mainInput }
})

function setup()
  return {}
end

function render(ctx, state)
  draw:setUniform("u_progress", { type = "float", value = ctx.progress })
end
```

- `require("render_graph")` 返回宿主 SDK；`require("lib.animation")` 加载 `files` 里声明的包内 `.lua` 模块（模块路径不能越出包）。
- 资源（buffer、mesh、program、texture、imageTexture、lut、renderTarget、font、svg、path）和绘制单元（`addDrawCell` / `addTextCell` / `addVectorCell` / `addGlyphRun`、`clear*`）必须在顶层代码或 `setup()` 里创建。
- `setup()` 执行完结构封存；`render(ctx, state)` 每帧调用，只能更新已有句柄。在 `render()` 里新建资源或追加绘制命令会立刻报 `... 必须在 setup() 之前创建/声明`。
- `setup()` 与 `render(ctx, state)` 必须同时定义，否则报 `效果包必须定义 setup()` / `效果包缺少 render(ctx, state)`。
- `state` 是 `setup()` 的返回值（非表时自动变成空表），可用于跨帧缓存，`return {}` 最省事。
- 可用标准库只有 Base / Table / String / Math；没有 `os`、`io`、`package`、网络，也没有定时器。

## 3. `render` 的 `ctx`

| 字段 | 含义 |
| --- | --- |
| `ctx.progress` | 多帧时为 frame / (durationFrames - 1)，单帧为 1 |
| `ctx.time` | 从效果起点算起的局部时间（秒，= `frame / fps`） |
| `ctx.frame` | 局部整数帧，从 0 开始 |
| `ctx.timelineFrame` | 工程绝对帧号 |
| `ctx.durationFrames` | 效果总帧数，结束帧不包含在区间内 |
| `ctx.duration` | 总秒数，等于 durationFrames / fps |
| `ctx.fps` | 工程帧率 |
| `ctx.width` / `ctx.height` | 当前输出尺寸（像素） |
| `ctx.params` | 参数值表，键名同 `config.params`；`texture` 参数的值是片段 ID 字符串，不要当纹理用 |
| `ctx.slots` | 槽位状态表，`ctx.slots[参数名] = { assigned, active, width, height }`；`active` 为 false 时采样到 1×1 透明黑 |
| `ctx.subjectTracks` | 每个 `subjectTrack` 参数有独立记录，绑定 ID 不进入 `ctx.params` |

`local target = ctx.subjectTracks.target` 读取名为 target 的参数。`assigned` 表示引用可解析，只有 `active` 为真才有几何数据。中心 `u,v` 使用主屏左下原点 UV，允许越界。`width,height` 是沿框自身轴的输出像素边长，`rotation` 是画布顺时针角度。缺帧时应显式隐藏图形或重置 uniform。轨迹不会接管视频。

在当前 render 内使用 `target:sample(-1)` 取前一工程帧，`target:sampleAt(ctx.timelineFrame + 1)` 取下一帧。两者都接受整数帧，可越过效果边界，返回同样的状态和几何字段。每次 render 的全部轨迹共用 256 个额外采样点，同一参数同一帧重复查询只计一次。

转场用 `ctx.progress`，固定频率动画用 `ctx.time`。调整左边界会重设局部时间零点。请根据当前帧直接求值，确保跳帧和逆向预览一致。

槽位纹理通过 `rg.externalTexture("参数名")` 拿到，参数名必须是 `config.params` 里 `type: "texture"` 的键；`MAIN_INPUT` 恒可用，不能用作参数名。

## 4. `rg` 资源 API

| 调用 | 返回 | 说明 |
| --- | --- | --- |
| `rg.externalTexture(name)` | 纹理句柄 | 宿主张量：`MAIN_INPUT` 或 `texture` 参数名 |
| `rg.outputTarget()` | pass 句柄 | 主屏输出，固定一个 |
| `rg.renderTarget(name, descriptor)` | pass 句柄 | 离屏 target；`descriptor` 支持 `width` / `height` / `format` / `minFilter` / `magFilter` / `wrapS` / `wrapT` |
| `rg.texture(name, descriptor)` | 纹理句柄 | 自建纹理；`width` / `height` 默认 `"viewport"`，`format` 默认 `"rgba8"` |
| `rg.imageTexture(name, { source = "assets/x.png" })` | 纹理句柄 | 包内图片，`source` 必须在 `files` 里；可加 `minFilter` / `magFilter` / `wrapS` / `wrapT` |
| `rg.lut(name, { source = "assets/look.cube" })` | 纹理句柄 + `.size` | 仅 3D LUT；生成 `size×size` 的 `size` 张切片拼图 |
| `rg.vertexBuffer({ data = {...}, type = "float32", usage = "static" })` | buffer 句柄 | `type`：`float32` / `uint8` / `uint16` / `uint32`；`usage`：`static` / `dynamic`；也可给 `capacity` / `count` |
| `rg.indexBuffer({ data = {...}, type = "uint16" })` | buffer 句柄 | 索引缓冲 |
| `rg.mesh({ vertexBuffers = { position = buf }, vertexCount = 6, attributes = { position = { components = 2, type = "float32" } } })` | mesh 句柄 | 可选 `indexBuffer`、`topology = "triangles"` / `"triangle-strip"` |
| `rg.program(name, { vertex = "shaders/fullscreen.vert", fragment = "shaders/effect.frag" })` | program 名 | 两个着色器都必须在 `files` 里；可选 `vertexInputs` |
| `rg.font(name, { family = "Noto Sans SC" })` | 字体名 | 省略 `source` 用内置字体；可选 `features`、`atlas = { pageSize, padding }` |
| `rg.svg(name, { source = "assets/icon.svg" })` | svg 句柄 | 或 `data = "<svg ...>"` 内联；`strict` 默认开启 |
| `rg.path({ d = "M 0 0 L 100 100", fill = "#fff" })` | svg 句柄 | 单 path；可选 `stroke` / `strokeWidth` / `fillRule` |
| `rg.glyphRun(name, { font = font, text = "ABC", size = 48 })` | 字形句柄 | 单独排版但不绘制，通常配合 `addGlyphRun` |

`width` / `height` 写成 `number` 或 `"viewport"`；`format` 支持 `rgba8` / `r8` / `rgba16f` / `rgba32f` / `r16f`。

## 5. pass 句柄与绘制单元

`outputTarget()` 与 `renderTarget()` 返回同一个 pass 句柄：

| 方法 | 说明 |
| --- | --- |
| `addDrawCell(name, { mesh, program, textures?, uniforms?, blend?, instanceCount? })` | 网格绘制单元 |
| `addTextCell(name, { font, text, size, position, color, lineHeight, letterSpacing, maxWidth, align, anchor, blend })` | 文本单元；`align`：`left` / `center` / `right`，`anchor`：`top-left` / `baseline` / `center` |
| `addVectorCell(name, { svg? / path?, transform?, width?, height?, opacity? })` | 矢量单元；`transform` 是 6 元仿射矩阵 `{ a, b, c, d, e, f }` |
| `addGlyphRun(name, { font, text, size })` | 逐字绘制单元，返回字形句柄 |
| `clear(color)` / `clearColor(attachment, color)` / `clearDepth(value)` | 清屏与清附件 |
| `setDepth({ enabled, func, write, clear })` | 深度状态 |
| `setRaster({ cull, frontFace, polygonOffset })` | 光栅状态 |

### 帧内可调用的句柄方法

- draw cell：`setUniform(name, { type, value })`、`setTextures(table)`、`setBlend(blend)`、`setEnabled(bool)`、`setInstanceCount(n)`、`update({ textures, uniforms, blend, instanceCount })`
- 文本：`setText`、`setPosition`、`setColor`、`setStyle`、`setBlend`、`setEnabled`
- 字形：`setText`、`setSize`、`setGlyph(index, transform)`、`setGlyphTransforms`、`getGlyphCount`、`setEnabled`
- 矢量单元：`setTransform`、`setOpacity`、`setViewport`、`setEnabled`
- svg：`setAttribute`、`setText`、`setData`、`hitTest`、`getDiagnostics`

`setGlyph` 的下标从 1 开始，对应排版后的字形序号；连字会减少字形数量，不能按字符数推算。

## 6. uniform 与纹理绑定

uniform 一律是 `{ type = "...", value = ... }`：

| `type` | `value` |
| --- | --- |
| `float` / `int` | 数字 |
| `vec2` / `vec3` / `vec4` | 数字数组，例如 `{ 0.1, 0.2, 0.3 }` |
| `ivec2` / `ivec3` / `ivec4` | 整数数组 |
| `mat4` | 16 个数字 |

- uniform 名必须与 fragment 里 `uniform` 声明完全一致；多余的名字不会报错，但也不生效。
- 纹理走 `textures` 表，值可以是资源句柄（`externalTexture` / `imageTexture` / `lut` / `texture` 的返回值）、资源名字符串，或 `{ name = "...", offset = 0, depth = true }`；`depth = true` 用于取可采样深度附件。
- `blend` 表字段：`enabled`、`srcRGB`、`dstRGB`、`srcAlpha`、`dstAlpha`、`equationRGB`、`equationAlpha`、`color`。
  - factor：`zero` / `one` / `src-color` / `one-minus-src-color` / `dst-color` / `one-minus-dst-color` / `src-alpha` / `one-minus-src-alpha` / `dst-alpha` / `one-minus-dst-alpha` / `constant-color` / `one-minus-constant-color` / `constant-alpha` / `one-minus-constant-alpha` / `src-alpha-saturate`
  - equation：`add` / `subtract` / `reverse-subtract` / `min` / `max`

## 7. 着色器约定

`shaders/fullscreen.vert`（全屏四边形）已经提供位置与 UV：

```glsl
#version 300 es
in vec2 a_position;
out vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
```

fragment 用 `#version 300 es`、`precision highp float;`，声明 `in vec2 v_uv;`、`out vec4 outColor;`。
`MAIN_INPUT` 是上游画面，采样得到的是上游颜色；透传效果就是 `outColor = texture(u_input, v_uv);`。
默认全屏顶点着色器将裁剪空间映射为 `[0,1]` 的 `v_uv`。左下角是 `(0, 0)`，右上角是 `(1, 1)`，X 向右、Y 向上。片段的 `visual.position.x` 和 `visual.position.y` 方向相同，以画布中心为原点，单位为像素。对于同一尺寸的画布，可以这样换算。

```glsl
vec2 uv = vec2(0.5) + positionPx / canvasSize;
vec2 positionPxFromUv = (uv - vec2(0.5)) * canvasSize;
```

`canvasSize` 是该画布的像素宽高。通过 Shader 采样平移整张画面时，从 `v_uv` 减去 `offsetPx / canvasSize` 再采样，正的 `offsetPx.y` 会让画面向上移动。

## 8. 常见效果片段

### 透传 + 强度混合

```lua
local rg = require("render_graph")
-- 顶点与 mesh 见第 2 节示例
local mainInput = rg.externalTexture("MAIN_INPUT")
local output = rg.outputTarget()
local draw = output:addDrawCell("effect", {
  mesh = quad, program = "effect", textures = { u_input = mainInput }
})

function setup() return {} end

function render(ctx, state)
  draw:setUniform("u_progress", { type = "float", value = ctx.progress })
  draw:setUniform("u_intensity", { type = "float", value = ctx.params.intensity or 1 })
end
```

### LUT 调色 + 包内图片叠加

```lua
local pattern = rg.imageTexture("pattern", { source = "assets/test-pattern.png", wrapS = "repeat", wrapT = "repeat" })
local cinematic = rg.lut("cinematic", { source = "assets/cinematic.cube" })
local draw = output:addDrawCell("effect", {
  mesh = quad, program = "effect",
  textures = { u_input = mainInput, u_pattern = pattern, u_lut = cinematic }
})

function render(ctx, state)
  draw:setUniform("u_lut_size", { type = "float", value = cinematic.size })
  draw:setUniform("u_lut_mix", { type = "float", value = ctx.params.lutMix or 0.6 })
end
```

### 两个片段之间的转场

`config.json` 里声明两个 `texture` 参数（例如 `from`、`to`），Lua 用同名 external texture：

```lua
local slotFrom = rg.externalTexture("from")
local slotTo = rg.externalTexture("to")

local function active(ctx, key)
  local slot = ctx.slots and ctx.slots[key]
  return slot ~= nil and slot.active and 1.0 or 0.0
end

function render(ctx, state)
  draw:setUniform("u_from_active", { type = "float", value = active(ctx, "from") })
  draw:setUniform("u_to_active", { type = "float", value = active(ctx, "to") })
  draw:setUniform("u_progress", { type = "float", value = ctx.progress })
end
```

槽位未绑定或这一帧没有画面时是 1×1 透明黑，记得用 `active` / `assigned` 兜底。

### 文字叠加

```lua
local font = rg.font("ui", { family = "Noto Sans SC" })
local title = output:addTextCell("title", {
  font = font, text = "LIGHT CUT", size = 64, position = { 80, 96 },
  anchor = "top-left", color = { 1, 1, 1, 1 }
})

function render(ctx, state)
  title:setText("FRAME " .. ctx.frame)
  title:setPosition({ 80, 96 + math.sin(ctx.time) * 6 })
end
```

## 9. 写入与验证流程

1. `read_file` 看现有 `config.json`、`main.lua`、着色器；覆盖文本前必须带 `expectedRevision`。
2. `write_file` 整篇写入或 `edit_file` 按行锚点局部改；效果包内文本与普通文本规则一致，不做 Lua 专用校验。
3. 新增或删除文件时同步 `config.json` 的 `files`（`entry` 必须在 `files` 内）。
4. `compile_effect` 传效果包目录路径，`failures` 为空才算通过；报错信息包含文件路径与行号。
5. 效果没有出现在画面上时，先确认 `compile_effect` 通过，再看效果片段是否在 effect 轨道上、时间范围是否覆盖播放头。

## 10. 限制

- 不能访问网络、文件系统、`localStorage`；只能读 `config.files` 里的包内文件。
- 不支持任意 WebGL / DOM API，绘制必须走 `render_graph` 的资源与绘制单元。
- 包内二进制字体（`.ttf` / `.otf`）尚未接入资产收集器；内置字体与 URL / `data:` 字体源可用。
- 文本 cell 只用一种字体，没有富文本、逐字混排或彩色 emoji。
- SVG 支持常用元素与滤镜子集，不承诺完整 SVG 2 规范；`strict` 开启时不支持的元素直接报错。
- `rg.lut` 只接受 3D `.cube`，1D LUT 会报错。
- 单次 Lua 调用有约 2 秒执行上限，`render` 里避免重循环。

## 11. 常见报错

| 报错 | 原因与处理 |
| --- | --- |
| `效果包必须定义 setup()` / `效果包缺少 render(ctx, state)` | 入口文件没写全局函数 `setup` / `render` |
| `... 必须在 setup() 之前创建/声明` | 在 `render()` 里新建资源或绘制单元，挪到顶层或 `setup()` |
| `externalTexture("x") 未声明；可用：...` | 用了不在 `params`（`type: "texture"`）里的名字，或漏写 `MAIN_INPUT` |
| `... 文件必须在 config.files 中声明` / `未声明` | 新文件没写进 `files`，或路径写成绝对路径 / 含 `..` |
| `config.json: schemaVersion 必须为 2` | 旧格式 `schemaVersion: 1`，需要改成 2 |
| `config.json: entry 必须包含在 files 中` | `files` 漏了入口文件 |
| `uniform x 必须是 { type, value } 表` | `setUniform` 的参数少写了 `type` 或 `value` |
| `纹理绑定 u_x 需要纹理句柄` | `textures` 里传了字符串以外的空值或普通表 |
| `Lua module not found: lib/x.lua` | `require` 的模块没写进 `files` |

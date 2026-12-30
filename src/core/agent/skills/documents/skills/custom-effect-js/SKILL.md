# JavaScript v3 自定义效果包

在 LightCut 中，效果包是类型为 `custom-effect` 的资产目录。在 `run_js` 中先查 `outputText(help("effect-js"))`，用 `fs.mkdir(root, { type: "custom-effect" })` 建包，再用 `timeline.insert` 把包根目录插入 `effect` 轨道。默认 `blank` 原样输出上游画面。示例预设有 `parameter-demo`、`crossfade-transition`。

[效果包 JavaScript · Effect Runtime]

`run_js` 编辑工程，效果包入口由独立渲染器调用。两者不共享 API 或状态。不要在 `run_js` 直接调用 `rg` 或执行包内模块。可查 `help("effect-js/rg")`、`help("effect-js/Context")`、`help("effect-js/DrawCell")`。

## 1. 清单和文件

空白包有四个文本文件，分别是 `config.json`、`main.js`、`shaders/fullscreen.vert` 和 `shaders/effect.frag`。下面的清单在空白包上增加了强度参数。

```json
{
  "schemaVersion": 3,
  "entry": "main.js",
  "files": ["main.js", "shaders/fullscreen.vert", "shaders/effect.frag"],
  "params": {
    "intensity": { "type": "number", "default": 1, "min": 0, "max": 1, "step": 0.01 }
  }
}
```

- 只接受 v3。入口省略时为 `main.js`，也可指定包内其他 `.js` 文本文件。宿主单独读取 `config.json`，不要将它列入 `files`。
- `files` 必须列出入口、依赖模块、着色器和用到的其他资源。路径相对包根，用 `/` 分隔，不允许重复、空段、绝对路径、协议、查询串、片段、`.` 或 `..`。
- 模块使用相对导入，如 `import { ease } from './lib/ease.js'`。说明符相对导入者，必须以 `./` 开头并写全 `.js`。不支持向上查找、npm、动态导入、循环依赖或顶层 `await`。资源路径始终相对包根。
- `params` 可省略。参数支持 `label` 和 `description`，新增片段时按 `default` 初始化。更新已有片段时，在脚本里为新增参数提供合理的默认值，用 `??` 保留零、空串和 false。

| 参数类型 | 取值规则 |
| --- | --- |
| `number`、`angle` | 数字默认值，可设 `min`、`max`、正数 `step`、0–6 位 `precision` 和 `unit`。角度默认用度 |
| `boolean`、`text` | 默认值分别为布尔值和字符串 |
| `enum` | `options` 包含字符串或 `{value, label}`，默认值必须在其中 |
| `texture` | 省略默认值或填空串。绑定视频或图片片段，不能使用 `MAIN_INPUT` 或双下划线前缀 |

## 2. 模块与生命周期

每个效果片段在独立的 QuickJS 环境中运行。入口须命名导出两个同步函数。顶层适合声明常量、函数和静态导入。宿主注入冻结的 `rg`，脚本可用 ECMAScript 内建对象，无法访问 DOM、网络、文件系统、Node.js、WebGL 上下文或 Agent 工具。

```js
export function setup() {
  const vertices = rg.vertexBuffer({
    type: 'float32',
    data: [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]
  })
  const quad = rg.mesh({
    vertexBuffers: { position: vertices },
    vertexCount: 6,
    attributes: { position: { components: 2, type: 'float32' } }
  })
  rg.program('effect', {
    vertex: 'shaders/fullscreen.vert',
    fragment: 'shaders/effect.frag'
  })
  const draw = rg.outputTarget().addDrawCell('effect', {
    mesh: quad,
    program: 'effect',
    textures: { u_input: rg.externalTexture('MAIN_INPUT') }
  })
  return { draw }
}

export function render(ctx, { draw }) {
  draw.setUniform('u_intensity', { type: 'float', value: ctx.params.intensity ?? 1 })
}
```

`setup()` 每次编译运行一次，创建全部资源、pass 和绘制命令。宿主把它返回的对象作为第二个参数传给每帧的 `render`，省略返回值时传入空对象。

**默认在 `render` 的参数列表里解构句柄。** 上例中，`setup` 返回 `{ draw }`，所以可以直接调用 `draw.setUniform(...)`。需要多个句柄时，写成 `return { draw, lut }` 和 `render(ctx, { draw, lut })`。若要替换状态对象中的字段，可以保留完整的 `state` 参数并直接更新该字段。

结构封存后，`render` 只能更新已有句柄，返回 `undefined`。禁止返回 Promise 或安排异步作业。重编译会丢弃旧状态，状态不写入工程。

## 3. 每帧的只读 ctx

| 字段 | 含义 |
| --- | --- |
| `timelineFrame`、`frame` | 工程整数帧和从效果起点算起的局部帧，局部帧从 0 开始 |
| `durationFrames`、`fps` | 帧数和工程帧率，结束帧不包含在区间内 |
| `time`、`duration` | 局部时间和总时长，单位为秒 |
| `progress` | 单帧为 1，多帧为 `frame / (durationFrames - 1)` |
| `width`、`height` | 当前输出画布的像素尺寸 |
| `params` | 参数键对应的数字、布尔值和字符串。纹理参数值为片段 ID |
| `slots[key]` | `{assigned, active, width, height}`。未激活时采样到 1×1 透明黑 |

用 `ctx.progress` 驱动转场，用 `ctx.time` 驱动固定频率动画。按当前帧直接计算结果，确保跳帧、倒放和导出一致。纹理槽位可接管来源片段，使用 `rg.externalTexture('from')` 等同名纹理，按 `active` 设置回退画面。

人像分割用 ai.segmentPortrait。主体传播用 ai.segmentSubject(path,{frame,mask})，必须传入锚帧的原尺寸二值蒙版，点选或框选用 ai.selectSubject。同步迭代 {frame,mask}，每帧用完 cv.release(mask)，迭代结束再释放输入蒙版。需要保存才用 fs.createVideo 写 gray8。

用 `ai.detectFaces`、`ai.detectObjects` 找框，或用 `ai.faceLandmarks`、`ai.poseLandmarks`、`ai.handLandmarks` 取关键点。单人多部位联动用 `ai.holisticLandmarks`。传入视频路径后按源帧迭代 `{frame,items}`，只保存所需点。检测框和点位以旋正后的原图像素为准，先映射裁切、变速和画布变换。缺失时隐藏或分段处理，数组下标不能标识同一人。跨镜头重新开流。

用 `ai.selectSubject` 在原素材画面上点选主体，取出 box 后调用 `cv.release(mask)`，box 可能为 null，也可直接用已知矩形框。用 `ai.trackSubject` 得到原素材逐帧数组。跟踪可能因连续低分提前停止并保留低分样本，先检查首尾的 `frame` 和 `score`。按需自行处理平滑、帧和画布映射，将结果写入效果包内的 JSON 文件，在 config.json 的 files 中声明。在 setup 中调用 `rg.loadJSON('points.json')` 并把数据放进返回对象，在 render 中按效果局部帧 `ctx.frame` 取值。

## 4. `rg` 资源 API

| 调用 | 用法 |
| --- | --- |
| `rg.outputTarget()` | 唯一主输出，返回 pass 句柄 |
| `rg.renderTarget(name, descriptor)` | 离屏 pass，可设宽高、格式、过滤、环绕、mipmaps 和 `depth: {format: 'depth24', sampled: true}` |
| `rg.externalTexture(name)` | 主屏 `MAIN_INPUT` 或清单声明的槽位 |
| `rg.texture(name, {width, height, format, data})` | 自建纹理。尺寸默认 `'viewport'`，格式默认 `'rgba8'`，还可用 `r8`、`rgba16f`、`rgba32f`、`r16f` |
| `rg.imageTexture(name, {source: 'assets/x.png'})` | 包内图片，可设 `minFilter`、`magFilter`、`wrapS`、`wrapT` |
| `rg.lut(name, {source: 'assets/look.cube'})` | 3D LUT 纹理，`.size` 是网格边长。按蓝色切片横向拼接，纹理宽为 size²、高为 size |
| `rg.vertexBuffer({data, type, usage})`、`rg.indexBuffer({data, type})` | 数字数组。顶点默认 `float32`，索引用 `uint16` 或 `uint32`。动态缓冲可设 `usage: 'dynamic'`、`capacity`、`count` |
| `rg.mesh({vertexBuffers, vertexCount, attributes})` | 见第 2 节。可指定 `indexBuffer`、`indexCount` 和拓扑 `triangles` 或 `triangle-strip` |
| `rg.program(name, {vertex, fragment, vertexInputs})` | 注册 GLSL ES 3.00 着色器，返回程序名。`vertexInputs` 可省略 |
| `rg.font(name, {family, source, features, atlas})` | 返回字体名。省略 `source` 用内置字体，自定义字体须为清单内的 TTF 或 OTF |
| `rg.glyphRun(name, {font, text, size})` | 独立字形布局，绘制时可直接用 pass 的 `addGlyphRun` |
| `rg.svg(name, {source: 'assets/icon.svg'})` | 引用已声明的包内 SVG 图片，或改传 `{data: '<svg ...>...</svg>'}`。内部图片和字体也须在清单中 |
| `rg.path({d: 'M0 0L100 100', stroke: '#fff'})` | 矢量路径，可设 `fill`、`strokeWidth` 和 `fillRule` |

## 5. 绘制与更新

在 `setup` 中调用 pass 的 `clear([r,g,b,a])`、`clearColor(attachment, color)`、`clearDepth(value)`、`setDepth({enabled, func, write, clear})`、`setRaster({cull, frontFace, polygonOffset})` 或以下方法。将需要逐帧更新的句柄从 `setup` 返回，在 `render` 的第二个参数中按名称解构。

| pass 方法 | 句柄更新方法 |
| --- | --- |
| `addDrawCell(name, {mesh, program, textures, uniforms, blend, instanceCount})` | `setUniform(name, {type, value})`、`setTextures(map)`、`setBlend(blend)`、`setEnabled(bool)`、`setInstanceCount(n)`、`update({textures, uniforms, blend, instanceCount})` |
| `addTextCell(name, {font, text, size, position, color, lineHeight, letterSpacing, maxWidth, align, anchor, blend})` | `setText`、`setPosition([x,y])`、`setColor([r,g,b,a])`、`setStyle`、`setEnabled` |
| `addGlyphRun(name, {font, text, size})` | `setText`、`setSize`、`getGlyphCount()`、`setGlyph(0, {position: [20,30], reveal: 1})`、`setGlyphTransforms`、`setBlend`、`setEnabled` |
| `addVectorCell(name, {svg, transform, width, height, opacity})` | 可用 `path` 代替 `svg`。支持 `setTransform([a,b,c,d,e,f])`、`setOpacity`、`setViewport(width,height)`、`setEnabled` |

- 字形从 0 开始，连字会改变数量。字体就绪后在 `render` 中按 `getGlyphCount()` 迭代。
- 动态缓冲用 `setData(values)`、`updateRange(offset, values)`、`setCount(n)`。矢量文档用 `setAttribute(id, key, value)`、`setText(id, text)`、`setData(d)`、`hitTest(x,y,width,height)`、`getDiagnostics()`。
- 纹理可传当前实例的真实句柄、纹理名，或 `{name: 'scene', offset: 0, depth: true}`。不要复制句柄或拼装 `{id}`。混合模式可用 `alpha`、`premultiplied`、`additive` 或含 `enabled`、RGB 与 Alpha 因子等字段的对象。
- uniform 名应和着色器一致。`float`、`int` 用数字，`vec2/3/4`、`ivec2/3/4` 和 `mat4` 用对应长度的数字数组，纹理用 `sampler2D`。颜色分量取 0 到 1。

### 多个 DrawCell 的组织方式

少量独立句柄直接解构，如 `render(ctx, { draw, lut })`。绘制单元较多时，按功能分组，让 `render` 只解构顶层分组。相关句柄用对象组织，如 `subject.body` 和 `subject.outline`。同类句柄用数组批量更新，如 `particles`。每组的更新函数只接收 `ctx` 和本组句柄。

下面的示例沿用第 2 节的 `quad`。在 `setup()` 中用 `rg.program` 注册 `body`、`outline`、`particle`、`glow` 和 `flare` 五个程序，粒子着色器声明 `uniform float u_phase`。最后用 `return createLayers(rg.outputTarget(), quad)` 返回分组。同一 pass 按创建 DrawCell 的顺序绘制，每帧根据 `ctx` 调用 `setEnabled` 控制显隐，确保跳帧和倒放时画面一致。

```js
function createLayers(pass, mesh) {
  const add = (name, program = name) => pass.addDrawCell(name, { mesh, program, blend: 'alpha' })
  const subject = { body: add('body'), outline: add('outline') }
  const particles = Array.from({ length: 4 }, (_, i) => add('particle_' + i, 'particle'))
  const lighting = { glow: add('glow'), flare: add('flare') }
  return { subject, particles, lighting }
}

export function render(ctx, { subject, particles, lighting }) {
  renderSubject(ctx, subject)
  renderParticles(ctx, particles)
  renderLighting(ctx, lighting)
}

function renderSubject(ctx, { body, outline }) {
  body.setEnabled(ctx.progress >= 0.1)
  outline.setEnabled(ctx.progress < 0.5)
}

function renderParticles(ctx, particles) {
  particles.forEach((draw, i) => {
    const phase = (ctx.time + i / particles.length) % 1
    draw.setUniform('u_phase', { type: 'float', value: phase })
  })
}

function renderLighting(ctx, { glow, flare }) {
  glow.setEnabled(ctx.progress >= 0.5)
  flare.setEnabled(Math.abs(ctx.progress - 0.5) < 0.05)
}
```

大量物体共享网格、程序和混合方式时，优先考虑实例化绘制。创建一个 DrawCell 并指定 `instanceCount`，在顶点着色器中用 `gl_InstanceID` 区分实例。数量变化时调用 `setInstanceCount(n)`，设为 0 可跳过整组绘制。

## 6. 着色器与验证

第 2 节示例使用空白包自带的顶点着色器。将以下内容写入 `shaders/effect.frag`，调整强度即可在原图与反色之间混合。

```glsl
#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_input;
uniform float u_intensity;
out vec4 outColor;

void main() {
  vec4 base = texture(u_input, v_uv);
  outColor = vec4(mix(base.rgb, 1.0 - base.rgb, u_intensity), base.a);
}
```

画布左下为 UV 原点，X 向右、Y 向上。片段位置以画布中心为原点，单位为像素。用 `vec2(0.5) + positionPx / canvasSize` 转为 UV。平移整张输入画面时从采样坐标减去位移。

1. 用 `fs.readText` 读取现有清单、入口和着色器。整篇覆盖无法通过工程撤销恢复，用 `fs.writeText` 修改。新建依赖时同步更新 `files`。
2. 对包根路径调用 `effects.compile`。只有 `compiledItemCount > 0`、`failures` 为空且 `compileSkipped` 为空才有已成功编译的实例。零实例或渲染器未就绪时明确说明尚未验证。
3. 缺命名导出时检查入口和 `export`。资源未声明时核对路径、大小写与清单。提示结构已封存时把资源创建移到 `setup`。脚本异常按阶段和文件行列定位。修复后显式重编译。
4. 编译成功后用 `outputImage("效果预览", media.readVisual(media.TIMELINE, frame))` 查看首、中、尾帧，验证实际输出。逐帧异常会使预览透传，并阻止受影响的截帧或视频导出。

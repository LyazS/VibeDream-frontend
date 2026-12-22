// 由 npm run generate:ptc-sdk 从 docs/custom-effect-js-sdk.md 和 .d.ts 生成。
export const effectPages: Record<string, string> = {
  overview:
    '两个执行环境\n\n| | run_js | 效果包 main.js |\n| --- | --- | --- |\n| 谁执行 | Agent 调用同步函数体 | 预览、截帧或导出时，渲染引擎调用 ES 模块的同步命名导出 |\n| 能做什么 | 用 fs、timeline、clip、effects 等编辑工程，用 print、show 输出 | 在 setup() 用 rg 声明渲染图，在 render(ctx, state) 更新已有句柄 |\n| 状态 | 全局 state 在同一会话跨轮保留 | setup 返回的对象仅属于当前效果实例，重编译即重置 |\n\n两个 QuickJS 环境不共享全局变量、API、对象或状态。禁止在 run_js 直接调用 rg、访问帧参数 ctx 或用 file 模式执行包内脚本。效果模块中没有 help、fs、print、options、浏览器、网络、Node.js 或 WebGL 上下文。用 run_js 写入源码并请求编译，由渲染器执行。\n在 run_js 用 print(help("effect-js/查询名")) 按需查阅。\nworkflow · 从 run_js 建包与验证\nconfig · 清单与资源\nsetup · 初始化\nrender · 逐帧更新\nexample · 完整示例 · 渐变反色\npasses · 多阶段绘制与着色器\ntracking · 纹理槽位与主体轨迹\nerrors · 限制与排查\n入口 rg、ctx、Pass、DrawCell、BufferHandle、TextCell、GlyphRun、GlyphCell、VectorDocument、VectorCell、FrameTrack。\nlist 列出成员，types 列出类型。按名称查详情，如 rg.renderTarget、DrawCell.setUniform、Context、ctx.progress。',
  workflow:
    "从 run_js 建包与验证\n\n下列代码只在 run_js 中执行。先用 timeline.tracks() 确认可用的 effect 轨道和空闲区间。此例假设工程第 0 帧起有可见素材，且已选好轨道 ID 放在 options.trackId。创建新目录时才调用 mkdir。\n\n```js\nconst root = '/反色'\nfs.mkdir(root, { type: 'custom-effect' })\nprint(fs.readText(root + '/main.js').content)\n```\n\n空白包已含直通着色器。下一次 run_js 将 example 页的三个代码块分别作为字符串传给 options.config、options.main、options.fragment。已有包先读全文，整篇覆盖无法通过工程撤销恢复。已有时间轴实例时跳过 insert。\n\n```js\nconst root = '/反色'\nfs.writeText(root + '/config.json', options.config)\nfs.writeText(root + '/main.js', options.main)\nfs.writeText(root + '/shaders/effect.frag', options.fragment)\nconst item = timeline.insert(root, { trackId: options.trackId, start: 0, duration: 90 })\nconst result = effects.compile(root)\nprint(result)\nif (result.compiledItemCount > 0 && !result.compileSkipped && !result.failures.length) {\n  for (const f of [item.start, item.start + 45, item.stop - 1]) {\n    show('效果预览，第 ' + f + ' 帧', media.readVisual(media.TIMELINE, f))\n  }\n}\n```\n\n只改实例参数时用 clip.get 取得原始快照，再用 clip.update 写入如 \"effect.intensity\" 的字段。源码修改后按包根目录重编译，所有引用该包的实例都会受影响。",
  config:
    "清单与资源\n\n空白包包含 config.json、main.js、shaders/fullscreen.vert 和 shaders/effect.frag。只接受 schemaVersion 3。entry 默认 main.js，必须指向 files 声明的 JS 文件。files 非空、去重，包括所有用到的脚本、着色器、图片、LUT 和字体，不列 config.json。资源路径相对包根，用 / 分隔，禁止绝对路径、协议、查询、片段、空段、. 和 ..。\n\n辅助模块用 `import { ease } from './lib/ease.js'`，相对导入者解析，必须使用 ./ 前缀和 .js 后缀。禁止 npm、循环依赖、动态导入、顶层 await 和跨目录向上查找。\n\nparams 是参数名到 Parameter 的映射。number、angle、text、boolean、enum 需要同类型 default。数字可指定 min、max、正 step、0–6 位 precision 和 unit，角度默认用度。enum 的 default 必须命中 options。texture 省略默认值或用空串，禁用 MAIN_INPUT 和 __ 前缀。subjectTrack 禁止默认值。已有实例可能缺少新增参数，读取时用 ?? 保留 0、false 和空串。",
  setup:
    "初始化\n\n入口顶层定义常量、函数及静态导入。每个实例编译时调用一次同步命名导出 setup()。只在这里调用 rg，创建资源、声明 pass 和绘制命令。至少声明主输出 rg.outputTarget()。返回对象作为本实例的 state，省略返回值时使用空对象。句柄不能复制、伪造或跨实例复用。\n\n```js\nexport function setup() {\n  const pass = rg.outputTarget()\n  pass.clear([0, 0, 0, 1])\n  const title = pass.addTextCell('title', { font: rg.font('ui'), text: '片头' })\n  return { title }\n}\n```",
  render:
    '逐帧更新\n\n渲染器调用同步命名导出 render(ctx, state)。配合 setup 页的标题示例，直接解构句柄。返回 undefined，不安排异步作业。图结构已封存，只更新已有句柄。通过 ctx 直接求值，避免依赖前一帧或累加时间，否则拖动、倒放和导出可能不同。\n\n```js\nexport function render(ctx, { title }) {\n  title.setPosition([ctx.width * 0.1, ctx.height * 0.5])\n  title.setColor([1, 1, 1, ctx.progress])\n}\n```\n\n区间为 [start, stop)，最后一帧为 stop - 1。单帧 progress 为 1，多帧从 0 到 1。ctx.time 是局部秒数，ctx.timelineFrame 是工程帧号。字段和取值见 Context。',
  example:
    '完整示例 · 渐变反色\n\n在空白包中保留 shaders/fullscreen.vert。依次写入 config.json、main.js 和 shaders/effect.frag。默认第一帧为原图，中间帧逐渐反色，最后一帧完全反色，透明度保持不变。\n\n```json\n{\n  "schemaVersion": 3,\n  "entry": "main.js",\n  "files": ["main.js", "shaders/fullscreen.vert", "shaders/effect.frag"],\n  "params": {\n    "intensity": { "type": "number", "default": 1, "min": 0, "max": 1, "step": 0.01 }\n  }\n}\n```\n\n```js\nexport function setup() {\n  const vertices = rg.vertexBuffer({ data: [-1, -1, 3, -1, -1, 3] })\n  const mesh = rg.mesh({\n    vertexBuffers: { position: vertices },\n    attributes: { position: { components: 2, type: \'float32\' } },\n    vertexCount: 3\n  })\n  const program = rg.program(\'fx\', {\n    vertex: \'shaders/fullscreen.vert\',\n    fragment: \'shaders/effect.frag\'\n  })\n  const draw = rg.outputTarget().addDrawCell(\'base\', {\n    mesh, program, textures: { u_input: rg.externalTexture(\'MAIN_INPUT\') }\n  })\n  return { draw }\n}\n\nexport function render(ctx, { draw }) {\n  const amount = (ctx.params.intensity ?? 1) * ctx.progress\n  draw.setUniform(\'u_amount\', { type: \'float\', value: amount })\n}\n```\n\n```glsl\n#version 300 es\nprecision highp float;\nin vec2 v_uv;\nuniform sampler2D u_input;\nuniform float u_amount;\nout vec4 outColor;\nvoid main() {\n  vec4 base = texture(u_input, v_uv);\n  outColor = vec4(mix(base.rgb, 1.0 - base.rgb, u_amount), base.a);\n}\n```',
  passes:
    "多阶段绘制与着色器\n\n在 example 的 setup 中，将创建 draw 和返回状态的部分替换为下段。先将主输入绘制到 scene，再把 scene 传给主输出。第一遍强度为零，第二遍继续由 render 更新。渲染器按依赖排序，同一 pass 内按命令顺序绘制。避免自读写与循环依赖。\n\n```js\nconst scene = rg.renderTarget('scene')\nscene.addDrawCell('copy', {\n  mesh, program, textures: { u_input: rg.externalTexture('MAIN_INPUT') },\n  uniforms: { u_amount: { type: 'float', value: 0 } }\n})\nconst draw = rg.outputTarget().addDrawCell('final', {\n  mesh, program, textures: { u_input: 'scene' }\n})\nreturn { draw }\n```\n\nGLSL ES 3.00 的 #version 300 es 放首行。空白模板输入 a_position 为二维坐标，输出 v_uv 左下为原点。纹理名与 sampler2D 一致，单次最多同时采样 8 个纹理。读取深度时目标指定 depth: { format: 'depth24', sampled: true }，采样传 { name: 'scene', depth: true }。offset 虽接受整数，执行器按名称取当前纹理，不能借此读取历史帧。",
  tracking:
    '纹理槽位与主体轨迹\n\n在 params 声明 `"from": {"type":"texture"}` 可绑定视频或图片片段。setup 通过 rg.externalTexture(\'from\') 接入，render 检查 ctx.slots.from?.active。assigned 表示已绑定，未激活时采样 1×1 透明黑。双路转场可再声明 to，按 ctx.progress 混合两路，缺路时显式选择回退。注意槽位可能接管来源片段。\n\n在 params 声明 `"target": {"type":"subjectTrack"}` 可绑定主体轨迹。以下 render 片段要求着色器已声明 vec3 u_light。中心为左下原点 UV，宽高为输出像素，旋转为顺时针角度。缺帧时将半径设为零。\n\n```js\nconst t = ctx.subjectTracks.target\nconst light = t?.active ? [t.u, t.v, Math.hypot(t.width, t.height) / 2] : [0, 0, 0]\ndraw.setUniform(\'u_light\', { type: \'vec3\', value: light })\n```\n\nsample(-1) 取前一工程帧，sampleAt(n) 取工程绝对帧。查询只能在当前 render 使用，所有轨迹共享 256 个额外采样点，同一参数同一帧只计一次。',
  errors:
    '限制与排查\n\n- 模块求值和 setup 各限 1 秒，render 限 150 毫秒。每实例 QuickJS 堆上限 32 MiB，句柄上限 4096。将固定计算移入 setup。\n- 模块错误先查清单、扩展名、路径大小写及同步命名导出。rg 未定义时核对执行环境。图已封存时把资源和绘制单元的创建移到 setup。\n- 画面异常先核对 GLSL 输入、纹理名、uniform 类型和向量长度、绘制顺序及槽位 active。布尔开关传 true 或 false。数组与字形索引从 0 开始。\n- 编译结果须同时满足 compiledItemCount > 0、failures 为空、compileSkipped 为空。零实例先确认包已插入效果轨道，renderer_not_ready 表示尚未验证。修复后显式重编译。编译成功仍需看首、中、尾帧，预览透传不代表效果生效。',
  EffectConfig:
    'config.json 由宿主读取。entry 默认 main.js，所有依赖必须列入 files。\ntype EffectConfig = {\n  schemaVersion: 3\n  entry?: string\n  files: string[]\n  params?: Record<string, Parameter>\n}',
  Parameter:
    "number 和 angle 的 step 为正，precision 为 0–6。enum 默认值须命中选项。\ntype Parameter = { label?: string; description?: string } & (\n  | {\n      type: 'number' | 'angle'\n      default: number\n      min?: number\n      max?: number\n      step?: number\n      precision?: number\n      unit?: string\n    }\n  | { type: 'text'; default: string }\n  | { type: 'boolean'; default: boolean }\n  | { type: 'enum'; default: string; options: (string | { value: string; label?: string })[] }\n  | { type: 'texture'; default?: '' }\n  | { type: 'subjectTrack'; default?: never }\n)",
  Setup:
    '每次编译调用一次。返回实例状态，省略返回值时宿主提供空对象。\ntype Setup<State extends object> = () => State | undefined',
  Render:
    '同步逐帧更新已有句柄，按当前帧求值，返回 undefined。\ntype Render<State extends object> = (ctx: Context, state: State) => undefined',
  Context:
    'render 的第一个参数。字段和各层映射只读，仅当前帧可查询轨迹。\ninterface Context {\n  readonly timelineFrame: number // 工程绝对帧。\n  readonly frame: number // 从效果起点算起的局部帧，起点为 0。\n  readonly durationFrames: number // 效果总帧数，工程区间为左闭右开。\n  readonly fps: number // 工程帧率。\n  readonly time: number // 局部时间，秒，frame / fps。\n  readonly duration: number // 总时长，秒，durationFrames / fps。\n  readonly progress: number // 单帧为 1，否则为 frame / (durationFrames - 1)。\n  readonly width: number // 输出画布宽度，像素。\n  readonly height: number // 输出画布高度，像素。\n  readonly params: Readonly<Record<string, number | string | boolean | undefined>> // 当前参数值。纹理值为片段 ID，轨迹对象另见 subjectTracks。\n  readonly slots: Readonly<Record<string, Slot | undefined>> // texture 参数名到本帧槽位状态的映射。\n  readonly subjectTracks: Readonly<Record<string, FrameTrack | undefined>> // subjectTrack 参数名到当前样本及查询方法的映射。\n}',
  Slot: 'assigned 表示已绑定，active 表示本帧可用。未激活时采样透明黑。\ntype Slot = Readonly<{ assigned: boolean; active: boolean; width: number; height: number }>',
  TrackSample:
    '仅 active 时有几何数据。中心为左下原点 UV，框边长为输出像素，rotation 为顺时针角度。\ntype TrackSample =\n  | { assigned: boolean; active: false }\n  | {\n      assigned: true\n      active: true\n      u: number\n      v: number\n      width: number\n      height: number\n      rotation: number\n    }',
  FrameTrack:
    '当前样本带查询方法，额外查询得到独立样本。\ntype FrameTrack = Readonly<TrackSample> & TrackQueries',
  TrackQueries:
    '仅在当前 render 内可用。每帧所有轨迹共用 256 个额外采样点。\ninterface TrackQueries {\n  sample(delta: number): TrackSample\n  sampleAt(timelineFrame: number): TrackSample\n}',
  Vec2: 'type Vec2 = [number, number]',
  Vec3: 'type Vec3 = [number, number, number]',
  Vec4: 'type Vec4 = [number, number, number, number]',
  Color: 'RGBA 四分量，范围 0–1。\ntype Color = Vec4',
  Matrix:
    'SVG 二维仿射变换 [a,b,c,d,e,f]，最后两项为平移量。\ntype Matrix = [number, number, number, number, number, number]',
  FilterMode: "type FilterMode = 'nearest' | 'linear'",
  WrapMode: "type WrapMode = 'clamp-to-edge' | 'repeat' | 'mirrored-repeat'",
  TextureOptions:
    "尺寸为正整数或 viewport（默认）。格式默认 rgba8，仅它可用 srgb。anisotropy 至少为 1。\ntype TextureOptions = {\n  width?: number | 'viewport'\n  height?: number | 'viewport'\n  format?: 'rgba8' | 'r8' | 'rgba16f' | 'rgba32f' | 'r16f'\n  colorSpace?: 'linear' | 'srgb'\n  minFilter?: FilterMode\n  magFilter?: FilterMode\n  wrapS?: WrapMode\n  wrapT?: WrapMode\n  mipmaps?: boolean\n  anisotropy?: number\n}",
  TargetOptions:
    "depth 默认关闭，true 创建不可采样的 depth24。读取深度须显式设 sampled。\ntype TargetOptions = TextureOptions & {\n  depth?:\n    | boolean\n    | { format: 'depth16' | 'depth24' | 'depth32f'; sampled?: boolean; clear?: number }\n}",
  Resource:
    '仅接收本次 setup 创建的原始句柄。复制或手写 id 无效。\ntype Resource<Kind extends string> = { readonly id: string; readonly [effectHandleBrand]: Kind }',
  Texture: "type Texture = Resource<'texture'>",
  Lut: 'type Lut = Texture & { readonly size: number }',
  Mesh: "type Mesh = Resource<'mesh'>",
  Sampler:
    '用已声明的资源名、纹理或离屏 pass 句柄。offset 默认 0，当前执行器不提供历史帧。\ntype Sampler = Texture | Pass | string | { name: string; offset?: number; depth?: boolean }',
  BufferType: "type BufferType = 'float32' | 'uint8' | 'uint16' | 'uint32'",
  BufferOptions:
    "默认 static，必须有数据。dynamic 可只给容量。capacity、count 默认等于 data.length，按元素计。\ntype BufferOptions = {\n  data?: number[]\n  capacity?: number\n  count?: number\n  usage?: 'static' | 'dynamic'\n}",
  VertexBuffer: "type VertexBuffer = Resource<'vertex'> & BufferHandle",
  IndexBuffer: "type IndexBuffer = Resource<'index'> & BufferHandle",
  VertexLayout:
    'stride 与 offset 按字节计，divisor 为每次属性推进所需实例数。\ntype VertexLayout = {\n  components: 1 | 2 | 3 | 4\n  type?: BufferType\n  normalized?: boolean\n  stride?: number\n  offset?: number\n  divisor?: number\n}',
  MeshOptions:
    "vertexCount 为正整数。各语义名与 attributes、程序 vertexInputs 一致。\ntype MeshOptions = {\n  vertexBuffers: Record<string, VertexBuffer>\n  vertexCount: number\n  indexBuffer?: IndexBuffer\n  indexCount?: number\n  topology?: 'triangles' | 'triangle-strip'\n  attributes?: Record<string, VertexLayout>\n}",
  ProgramOptions:
    'type ProgramOptions = { vertex: string; fragment: string; vertexInputs?: Record<string, string> }',
  FontOptions:
    'type FontOptions = {\n  family?: string\n  source?: string\n  features?: string[]\n  atlas?: { pageSize?: number; padding?: number }\n}',
  GlyphOptions:
    "type GlyphOptions = { font: string; text?: string; size?: number; atlas?: 'msdf' }",
  SvgOptions:
    'source 和 data 二选一。strict 默认开启，font 是默认字体名，fonts 将字体描述映射到已登记字体名。\ntype SvgOptions = ({ source: string; data?: never } | { data: string; source?: never }) & {\n  strict?: boolean\n  font?: string\n  fonts?: Record<string, string>\n}',
  PathOptions:
    "type PathOptions = {\n  d: string\n  fill?: string\n  stroke?: string\n  strokeWidth?: number\n  fillRule?: 'nonzero' | 'evenodd'\n}",
  RenderGraph:
    "全局 rg。仅 setup 可调用，所有资源属于当前实例。\ninterface RenderGraph {\n  outputTarget(): Pass\n  renderTarget(name: string, options?: TargetOptions): Pass\n  externalTexture(name: string): Texture\n  texture(name: string, options: TextureOptions & { data?: number[] }): Texture\n  imageTexture(name: string, options: TextureOptions & { source: string }): Texture\n  lut(name: string, options: { source: string }): Lut\n  vertexBuffer(options: BufferOptions & { type?: BufferType }): VertexBuffer\n  indexBuffer(options: BufferOptions & { type?: 'uint16' | 'uint32' }): IndexBuffer\n  mesh(options: MeshOptions): Mesh\n  program(name: string, options: ProgramOptions): string\n  font(name: string, options?: FontOptions): string\n  glyphRun(name: string, options: GlyphOptions): GlyphRun\n  svg(name: string, options: SvgOptions): VectorDocument\n  path(options: PathOptions): VectorDocument\n}",
  BufferHandle:
    '更新已有缓冲，容量固定。\ninterface BufferHandle {\n  setData(values: number[]): void\n  updateRange(offset: number, values: number[]): void\n  setCount(count: number): void\n}',
  DepthState:
    "type DepthState = {\n  enabled?: boolean\n  func?: 'never' | 'less' | 'equal' | 'lequal' | 'greater' | 'notequal' | 'gequal' | 'always'\n  write?: boolean\n  clear?: number\n}",
  RasterState:
    "type RasterState = {\n  cull?: 'back' | 'front' | 'none'\n  frontFace?: 'ccw' | 'cw'\n  polygonOffset?: { factor: number; units: number }\n}",
  BlendFactor:
    "type BlendFactor =\n  | 'zero'\n  | 'one'\n  | 'src-color'\n  | 'one-minus-src-color'\n  | 'dst-color'\n  | 'one-minus-dst-color'\n  | 'src-alpha'\n  | 'one-minus-src-alpha'\n  | 'dst-alpha'\n  | 'one-minus-dst-alpha'\n  | 'constant-color'\n  | 'one-minus-constant-color'\n  | 'constant-alpha'\n  | 'one-minus-constant-alpha'\n  | 'src-alpha-saturate'",
  BlendEquation: "type BlendEquation = 'add' | 'subtract' | 'reverse-subtract' | 'min' | 'max'",
  TextBlend: "type TextBlend = 'alpha' | 'premultiplied' | 'additive'",
  Blend:
    '预设或分通道配置。省略 blend 不混合，用 {enabled:false} 关闭。\ntype Blend =\n  | TextBlend\n  | {\n      enabled?: boolean\n      srcRGB?: BlendFactor\n      dstRGB?: BlendFactor\n      srcAlpha?: BlendFactor\n      dstAlpha?: BlendFactor\n      equationRGB?: BlendEquation\n      equationAlpha?: BlendEquation\n      color?: Color\n    }',
  Uniform:
    "名称、类型须与 GLSL 一致，矩阵用 16 个数字。\ntype Uniform =\n  | { type: 'float' | 'int'; value: number }\n  | { type: 'vec2' | 'ivec2'; value: Vec2 }\n  | { type: 'vec3' | 'ivec3'; value: Vec3 }\n  | { type: 'vec4' | 'ivec4'; value: Vec4 }\n  | { type: 'mat4'; value: number[] }\n  | { type: 'sampler2D'; value: Sampler }",
  DrawUpdate:
    'type DrawUpdate = {\n  textures?: Record<string, Sampler>\n  uniforms?: Record<string, Uniform>\n  blend?: Blend\n  instanceCount?: number\n}',
  DrawOptions: 'type DrawOptions = DrawUpdate & { mesh: Mesh; program: string }',
  TextStyle:
    "size、lineHeight、maxWidth 为正数。颜色为 0–1 RGBA。\ntype TextStyle = {\n  size?: number\n  color?: Color\n  lineHeight?: number\n  letterSpacing?: number\n  maxWidth?: number\n  align?: 'left' | 'center' | 'right'\n  anchor?: 'top-left' | 'baseline' | 'center'\n}",
  TextOptions:
    'type TextOptions = TextStyle & { font: string; text?: string; position?: Vec2; blend?: TextBlend }',
  GlyphTransform:
    'rotation 用弧度，opacity 和 reveal 取 0–1。\ntype GlyphTransform = {\n  position?: Vec2\n  scale?: Vec2\n  rotation?: number\n  color?: Color\n  opacity?: number\n  reveal?: number\n}',
  VectorOptions:
    'type VectorOptions = ({ svg: VectorDocument } | { path: VectorDocument }) & {\n  transform?: Matrix\n  width?: number\n  height?: number\n  opacity?: number\n}',
  Pass: "主输出或离屏目标的绘制阶段。所有方法只在 setup 中调用，命令按添加顺序绘制。\ninterface Pass extends Resource<'pass'> {\n  clear(color: Color): void\n  clearColor(attachment: 'color', color: Color): void\n  clearDepth(value: number): void\n  setDepth(state: DepthState): void\n  setRaster(state: RasterState): void\n  addDrawCell(name: string, options: DrawOptions): DrawCell\n  addTextCell(name: string, options: TextOptions): TextCell\n  addGlyphRun(name: string, options: GlyphOptions): GlyphCell\n  addVectorCell(name: string, options: VectorOptions): VectorCell\n}",
  DrawCell:
    'Pass.addDrawCell 返回的句柄。每帧更新着色器输入与绘制状态。\ninterface DrawCell {\n  setUniform(name: string, binding: Uniform): void\n  setTextures(textures: Record<string, Sampler>): void\n  setBlend(blend: Blend): void\n  setEnabled(enabled: boolean): void\n  setInstanceCount(count: number): void\n  update(options: DrawUpdate): void\n}',
  TextCell:
    'Pass.addTextCell 返回的排版文字句柄。\ninterface TextCell {\n  setText(text: string): void\n  setPosition(position: Vec2): void\n  setColor(color: Color): void\n  setStyle(style: TextStyle): void\n  setEnabled(enabled: boolean): void\n}',
  GlyphRun:
    "逐字排版句柄。渲染时按实际字形数更新，连字可能改变数量。\ninterface GlyphRun extends Resource<'glyph'> {\n  setText(text: string): void\n  setSize(size: number): void\n  getGlyphCount(): number\n  setGlyph(index: number, transform: GlyphTransform): void\n  setGlyphTransforms(transforms: GlyphTransform[]): void\n}",
  GlyphCell:
    'Pass.addGlyphRun 返回的可绘制布局，另有 GlyphRun 的所有方法。\ninterface GlyphCell extends GlyphRun {\n  setEnabled(enabled: boolean): void\n  setBlend(blend: TextBlend): void\n}',
  VectorDocument:
    "rg.svg 或 rg.path 返回的文档，可在 render 内修改。\ninterface VectorDocument extends Resource<'vector'> {\n  setAttribute(id: string, attribute: string, value: string | number): void\n  setText(id: string, text: string): void\n  setData(d: string): void\n  hitTest(x: number, y: number, width: number, height: number): string[]\n  getDiagnostics(): string[]\n}",
  VectorCell:
    'Pass.addVectorCell 返回的绘制句柄，与矢量文档分开。\ninterface VectorCell {\n  setTransform(transform: Matrix): void\n  setOpacity(opacity: number): void\n  setViewport(width: number, height: number): void\n  setEnabled(enabled: boolean): void\n}',
  'ctx.timelineFrame': 'ctx.timelineFrame: number\n工程绝对帧。',
  'ctx.frame': 'ctx.frame: number\n从效果起点算起的局部帧，起点为 0。',
  'ctx.durationFrames': 'ctx.durationFrames: number\n效果总帧数，工程区间为左闭右开。',
  'ctx.fps': 'ctx.fps: number\n工程帧率。',
  'ctx.time': 'ctx.time: number\n局部时间，秒，frame / fps。',
  'ctx.duration': 'ctx.duration: number\n总时长，秒，durationFrames / fps。',
  'ctx.progress': 'ctx.progress: number\n单帧为 1，否则为 frame / (durationFrames - 1)。',
  'ctx.width': 'ctx.width: number\n输出画布宽度，像素。',
  'ctx.height': 'ctx.height: number\n输出画布高度，像素。',
  'ctx.params':
    'ctx.params: Readonly<Record<string, number | string | boolean | undefined>>\n当前参数值。纹理值为片段 ID，轨迹对象另见 subjectTracks。',
  'ctx.slots':
    'ctx.slots: Readonly<Record<string, Slot | undefined>>\ntexture 参数名到本帧槽位状态的映射。',
  'ctx.subjectTracks':
    'ctx.subjectTracks: Readonly<Record<string, FrameTrack | undefined>>\nsubjectTrack 参数名到当前样本及查询方法的映射。',
  'FrameTrack.sample':
    'FrameTrack.sample(delta: number): TrackSample\n偏移量为安全整数，负数向前查询，缺帧检查 active。\n示例 track.sample(-1)',
  'FrameTrack.sampleAt':
    'FrameTrack.sampleAt(timelineFrame: number): TrackSample\n按工程绝对帧查询，帧号为安全整数。\n示例 track.sampleAt(ctx.timelineFrame)',
  'rg.outputTarget':
    'rg.outputTarget(): Pass\n返回唯一的主输出 pass。重复调用复用同一句柄。\n示例 const output = rg.outputTarget()',
  'rg.renderTarget':
    "rg.renderTarget(name: string, options?: TargetOptions): Pass\n建立离屏 pass。相同名称复用首份配置，后续 pass 按名采样。\n示例 const scene = rg.renderTarget('scene', { depth: { format: 'depth24', sampled: true } })",
  'rg.externalTexture':
    "rg.externalTexture(name: string): Texture\n读取上游合成画面 MAIN_INPUT 或已声明的 texture 槽位。\n示例 const input = rg.externalTexture('MAIN_INPUT')",
  'rg.texture':
    "rg.texture(name: string, options: TextureOptions & { data?: number[] }): Texture\n创建纹理。传普通数组，不能传 source，图片用 imageTexture。\n示例 const white = rg.texture('white', { width: 1, height: 1, data: [255,255,255,255] })",
  'rg.imageTexture':
    "rg.imageTexture(name: string, options: TextureOptions & { source: string }): Texture\n加载清单内的图片，路径相对包根。\n示例 const mask = rg.imageTexture('mask', { source: 'assets/mask.png' })",
  'rg.lut':
    "rg.lut(name: string, options: { source: string }): Lut\n仅支持 3D .cube，蓝色切片横向排列，宽 size²、高 size。\n示例 const lut = rg.lut('look', { source: 'assets/look.cube' })",
  'rg.vertexBuffer':
    'rg.vertexBuffer(options: BufferOptions & { type?: BufferType }): VertexBuffer\n默认 float32。所有顶点和索引缓冲总容量不超过 4194304 个元素。\n示例 const vertices = rg.vertexBuffer({ data: [-1,-1, 3,-1, -1,3] })',
  'rg.indexBuffer':
    "rg.indexBuffer(options: BufferOptions & { type?: 'uint16' | 'uint32' }): IndexBuffer\n默认 uint16，大索引用 uint32。\n示例 const indices = rg.indexBuffer({ data: [0,1,2] })",
  'rg.mesh':
    'rg.mesh(options: MeshOptions): Mesh\n创建网格，默认 triangles。二维全屏三角形显式指定两分量 position。\n示例 const mesh = rg.mesh({ vertexBuffers: { position: vertices }, vertexCount: 3, attributes: { position: { components: 2 } } })',
  'rg.program':
    "rg.program(name: string, options: ProgramOptions): string\n注册 GLSL ES 3.00 文件并返回程序名。默认 position、normal、uv0、color0 映射到同名 a_ 前缀输入。\n示例 const program = rg.program('fx', { vertex: 'shaders/fullscreen.vert', fragment: 'shaders/effect.frag' })",
  'rg.font':
    "rg.font(name: string, options?: FontOptions): string\n登记字体并返回字体名，省略 source 用内置 Noto Sans SC。自定义字体须在清单内。\n示例 const font = rg.font('ui')",
  'rg.glyphRun':
    "rg.glyphRun(name: string, options: GlyphOptions): GlyphRun\n仅创建独立字形布局，绘制文字用 Pass.addGlyphRun。\n示例 const run = rg.glyphRun('measure', { font, text: '标题' })",
  'rg.svg':
    "rg.svg(name: string, options: SvgOptions): VectorDocument\n加载包内 SVG 或内联 XML。内部图片和字体也须在清单中。\n示例 const icon = rg.svg('icon', { source: 'assets/icon.svg' })",
  'rg.path':
    "rg.path(options: PathOptions): VectorDocument\n从非空路径创建带 id=\"path\" 的文档。默认黑色填充、无描边、线宽 1。\n示例 const path = rg.path({ d: 'M0 0L80 80', stroke: '#fff' })",
  'BufferHandle.setData':
    'BufferHandle.setData(values: number[]): void\ndynamic 专用。从头写入，尾部清零，count 变为数组长度。\n示例 buffer.setData([0,0, 1,0, 0,1])',
  'BufferHandle.updateRange':
    'BufferHandle.updateRange(offset: number, values: number[]): void\ndynamic 专用。按元素偏移写入，不得越界，必要时增大 count。\n示例 buffer.updateRange(2, [0.5,1])',
  'BufferHandle.setCount':
    'BufferHandle.setCount(count: number): void\n有效元素数为 0 到 capacity 之间的整数。\n示例 buffer.setCount(6)',
  'Pass.clear':
    'Pass.clear(color: Color): void\n在命令序列中插入清屏。\n示例 pass.clear([0,0,0,0])',
  'Pass.clearColor':
    "Pass.clearColor(attachment: 'color', color: Color): void\n只对离屏目标生效，开始绘制前清除 color 附件。主输出请用 clear。\n示例 pass.clearColor('color', [0,0,0,1])",
  'Pass.clearDepth':
    'Pass.clearDepth(value: number): void\n清除已有深度附件，范围 0–1。\n示例 pass.clearDepth(1)',
  'Pass.setDepth':
    "Pass.setDepth(state: DepthState): void\n为带深度附件的目标配置深度测试和写入。\n示例 pass.setDepth({ enabled: true, func: 'less', write: true })",
  'Pass.setRaster':
    "Pass.setRaster(state: RasterState): void\n配置剔除、正面绕序及多边形偏移。\n示例 pass.setRaster({ cull: 'back', frontFace: 'ccw' })",
  'Pass.addDrawCell':
    "Pass.addDrawCell(name: string, options: DrawOptions): DrawCell\n用网格和程序创建绘制单元。默认启用，实例数为 1。\n示例 const draw = pass.addDrawCell('base', { mesh, program, textures: { u_input: input } })",
  'Pass.addTextCell':
    "Pass.addTextCell(name: string, options: TextOptions): TextCell\n创建排版文字，默认空串、24 像素、白色、位置 [0,0]、预乘混合。\n示例 const title = pass.addTextCell('title', { font, text: '标题', size: 48 })",
  'Pass.addGlyphRun':
    "Pass.addGlyphRun(name: string, options: GlyphOptions): GlyphCell\n创建并绘制可逐字更新的布局，默认 24 像素、MSDF、预乘混合。\n示例 const glyphs = pass.addGlyphRun('words', { font, text: '逐字显示' })",
  'Pass.addVectorCell':
    "Pass.addVectorCell(name: string, options: VectorOptions): VectorCell\n绘制 SVG 或路径。默认单位矩阵，opacity 为 1。\n示例 const layer = pass.addVectorCell('logo', { svg: icon, width: 100, height: 100 })",
  'DrawCell.setUniform':
    "DrawCell.setUniform(name: string, binding: Uniform): void\n按名覆盖一个 uniform，保留其余绑定。\n示例 draw.setUniform('u_time', { type: 'float', value: ctx.time })",
  'DrawCell.setTextures':
    'DrawCell.setTextures(textures: Record<string, Sampler>): void\n按采样器名合并已有资源绑定。单次绘制最多同时采样 8 个纹理。\n示例 draw.setTextures({ u_input: input })',
  'DrawCell.setBlend':
    "DrawCell.setBlend(blend: Blend): void\n替换混合配置。\n示例 draw.setBlend('additive')",
  'DrawCell.setEnabled':
    'DrawCell.setEnabled(enabled: boolean): void\n控制是否绘制，必须传布尔值。\n示例 draw.setEnabled(ctx.progress > 0)',
  'DrawCell.setInstanceCount':
    'DrawCell.setInstanceCount(count: number): void\n非负整数，0 跳过绘制。着色器用 gl_InstanceID 区分实例。\n示例 draw.setInstanceCount(100)',
  'DrawCell.update':
    "DrawCell.update(options: DrawUpdate): void\n合并指定纹理和 uniform，可同时替换混合配置及实例数。显隐用 setEnabled。\n示例 draw.update({ uniforms: { u_phase: { type: 'float', value: ctx.progress } }, instanceCount: 3 })",
  'TextCell.setText':
    'TextCell.setText(text: string): void\n替换文本并更新布局。\n示例 title.setText(String(ctx.frame))',
  'TextCell.setPosition':
    'TextCell.setPosition(position: Vec2): void\n更新位置，单位为像素。\n示例 title.setPosition([40,80])',
  'TextCell.setColor':
    'TextCell.setColor(color: Color): void\n更新 RGBA 颜色。\n示例 title.setColor([1,1,1,ctx.progress])',
  'TextCell.setStyle':
    "TextCell.setStyle(style: TextStyle): void\n局部更新排版样式。\n示例 title.setStyle({ size: 48, align: 'center' })",
  'TextCell.setEnabled':
    'TextCell.setEnabled(enabled: boolean): void\n控制文字显隐。\n示例 title.setEnabled(true)',
  'GlyphRun.setText':
    "GlyphRun.setText(text: string): void\n替换文字，更新后重新查询字形数。\n示例 glyphs.setText('你好')",
  'GlyphRun.setSize':
    'GlyphRun.setSize(size: number): void\n设置正数字号。\n示例 glyphs.setSize(36)',
  'GlyphRun.getGlyphCount':
    'GlyphRun.getGlyphCount(): number\n字体就绪前为码点数，在 render 中获取整形后的数量。\n示例 const n = glyphs.getGlyphCount()',
  'GlyphRun.setGlyph':
    'GlyphRun.setGlyph(index: number, transform: GlyphTransform): void\n从 0 开始，索引必须小于字形数。\n示例 if (glyphs.getGlyphCount()) glyphs.setGlyph(0, { reveal: ctx.progress })',
  'GlyphRun.setGlyphTransforms':
    'GlyphRun.setGlyphTransforms(transforms: GlyphTransform[]): void\n整批替换，数组长度必须等于字形数。\n示例 glyphs.setGlyphTransforms(Array.from({ length: glyphs.getGlyphCount() }, () => ({ opacity: ctx.progress })))',
  'GlyphCell.setEnabled':
    'GlyphCell.setEnabled(enabled: boolean): void\n控制整组字形显隐。\n示例 glyphs.setEnabled(true)',
  'GlyphCell.setBlend':
    "GlyphCell.setBlend(blend: TextBlend): void\n选择文字混合预设。\n示例 glyphs.setBlend('premultiplied')",
  'VectorDocument.setAttribute':
    "VectorDocument.setAttribute(id: string, attribute: string, value: string | number): void\n按元素 id 设置 SVG 属性。\n示例 path.setAttribute('path', 'stroke', '#f80')",
  'VectorDocument.setText':
    "VectorDocument.setText(id: string, text: string): void\n更新指定文本元素的内容。\n示例 icon.setText('label', '完成')",
  'VectorDocument.setData':
    "VectorDocument.setData(d: string): void\n替换 id 为 path 的元素的 d 属性。\n示例 path.setData('M0 0L30 20')",
  'VectorDocument.hitTest':
    'VectorDocument.hitTest(x: number, y: number, width: number, height: number): string[]\n按指定视口查询命中的元素 ID 列表。\n示例 const hits = icon.hitTest(20, 10, 100, 100)',
  'VectorDocument.getDiagnostics':
    'VectorDocument.getDiagnostics(): string[]\n返回诊断消息副本，排查非严格模式下的兼容问题。\n示例 const messages = icon.getDiagnostics()',
  'VectorCell.setTransform':
    'VectorCell.setTransform(transform: Matrix): void\n替换六分量仿射矩阵。\n示例 layer.setTransform([1,0,0,1,ctx.frame,0])',
  'VectorCell.setOpacity':
    'VectorCell.setOpacity(opacity: number): void\n设置 0–1 的透明度。\n示例 layer.setOpacity(ctx.progress)',
  'VectorCell.setViewport':
    'VectorCell.setViewport(width: number, height: number): void\n设置正数宽高。\n示例 layer.setViewport(ctx.width, ctx.height)',
  'VectorCell.setEnabled':
    'VectorCell.setEnabled(enabled: boolean): void\n控制矢量层显隐。\n示例 layer.setEnabled(true)',
  rg: "全局 rg。仅 setup 可调用，所有资源属于当前实例。\ninterface RenderGraph {\n  outputTarget(): Pass\n  renderTarget(name: string, options?: TargetOptions): Pass\n  externalTexture(name: string): Texture\n  texture(name: string, options: TextureOptions & { data?: number[] }): Texture\n  imageTexture(name: string, options: TextureOptions & { source: string }): Texture\n  lut(name: string, options: { source: string }): Lut\n  vertexBuffer(options: BufferOptions & { type?: BufferType }): VertexBuffer\n  indexBuffer(options: BufferOptions & { type?: 'uint16' | 'uint32' }): IndexBuffer\n  mesh(options: MeshOptions): Mesh\n  program(name: string, options: ProgramOptions): string\n  font(name: string, options?: FontOptions): string\n  glyphRun(name: string, options: GlyphOptions): GlyphRun\n  svg(name: string, options: SvgOptions): VectorDocument\n  path(options: PathOptions): VectorDocument\n}",
  ctx: 'render 的第一个参数。字段和各层映射只读，仅当前帧可查询轨迹。\ninterface Context {\n  readonly timelineFrame: number // 工程绝对帧。\n  readonly frame: number // 从效果起点算起的局部帧，起点为 0。\n  readonly durationFrames: number // 效果总帧数，工程区间为左闭右开。\n  readonly fps: number // 工程帧率。\n  readonly time: number // 局部时间，秒，frame / fps。\n  readonly duration: number // 总时长，秒，durationFrames / fps。\n  readonly progress: number // 单帧为 1，否则为 frame / (durationFrames - 1)。\n  readonly width: number // 输出画布宽度，像素。\n  readonly height: number // 输出画布高度，像素。\n  readonly params: Readonly<Record<string, number | string | boolean | undefined>> // 当前参数值。纹理值为片段 ID，轨迹对象另见 subjectTracks。\n  readonly slots: Readonly<Record<string, Slot | undefined>> // texture 参数名到本帧槽位状态的映射。\n  readonly subjectTracks: Readonly<Record<string, FrameTrack | undefined>> // subjectTrack 参数名到当前样本及查询方法的映射。\n}',
  list: 'ctx.timelineFrame、ctx.frame、ctx.durationFrames、ctx.fps、ctx.time、ctx.duration、ctx.progress、ctx.width、ctx.height、ctx.params、ctx.slots、ctx.subjectTracks、FrameTrack.sample、FrameTrack.sampleAt、rg.outputTarget、rg.renderTarget、rg.externalTexture、rg.texture、rg.imageTexture、rg.lut、rg.vertexBuffer、rg.indexBuffer、rg.mesh、rg.program、rg.font、rg.glyphRun、rg.svg、rg.path、BufferHandle.setData、BufferHandle.updateRange、BufferHandle.setCount、Pass.clear、Pass.clearColor、Pass.clearDepth、Pass.setDepth、Pass.setRaster、Pass.addDrawCell、Pass.addTextCell、Pass.addGlyphRun、Pass.addVectorCell、DrawCell.setUniform、DrawCell.setTextures、DrawCell.setBlend、DrawCell.setEnabled、DrawCell.setInstanceCount、DrawCell.update、TextCell.setText、TextCell.setPosition、TextCell.setColor、TextCell.setStyle、TextCell.setEnabled、GlyphRun.setText、GlyphRun.setSize、GlyphRun.getGlyphCount、GlyphRun.setGlyph、GlyphRun.setGlyphTransforms、GlyphCell.setEnabled、GlyphCell.setBlend、VectorDocument.setAttribute、VectorDocument.setText、VectorDocument.setData、VectorDocument.hitTest、VectorDocument.getDiagnostics、VectorCell.setTransform、VectorCell.setOpacity、VectorCell.setViewport、VectorCell.setEnabled',
  types:
    'Blend、BlendEquation、BlendFactor、BufferHandle、BufferOptions、BufferType、Color、Context、DepthState、DrawCell、DrawOptions、DrawUpdate、EffectConfig、FilterMode、FontOptions、FrameTrack、GlyphCell、GlyphOptions、GlyphRun、GlyphTransform、IndexBuffer、Lut、Matrix、Mesh、MeshOptions、Parameter、Pass、PathOptions、ProgramOptions、RasterState、Render、RenderGraph、Resource、Sampler、Setup、Slot、SvgOptions、TargetOptions、TextBlend、TextCell、TextOptions、TextStyle、Texture、TextureOptions、TrackQueries、TrackSample、Uniform、Vec2、Vec3、Vec4、VectorCell、VectorDocument、VectorOptions、VertexBuffer、VertexLayout、WrapMode',
}
export const effectRelated: Record<string, string[]> = {
  EffectConfig: ['Parameter'],
  'ctx.slots': ['Slot'],
  'ctx.subjectTracks': ['FrameTrack', 'TrackSample'],
  FrameTrack: ['TrackSample', 'TrackQueries'],
  'FrameTrack.sample': ['TrackSample'],
  'FrameTrack.sampleAt': ['TrackSample'],
  Color: ['Vec4'],
  TextureOptions: ['FilterMode', 'WrapMode'],
  TargetOptions: ['TextureOptions', 'FilterMode', 'WrapMode'],
  Texture: ['Resource'],
  Lut: ['Texture', 'Resource'],
  Mesh: ['Resource'],
  Sampler: ['Texture', 'Resource'],
  VertexBuffer: ['Resource'],
  IndexBuffer: ['Resource'],
  VertexLayout: ['BufferType'],
  MeshOptions: ['VertexBuffer', 'Resource', 'IndexBuffer', 'VertexLayout', 'BufferType'],
  'rg.renderTarget': ['TargetOptions', 'TextureOptions', 'FilterMode', 'WrapMode'],
  'rg.externalTexture': ['Texture', 'Resource'],
  'rg.texture': ['TextureOptions', 'FilterMode', 'WrapMode', 'Texture', 'Resource'],
  'rg.imageTexture': ['TextureOptions', 'FilterMode', 'WrapMode', 'Texture', 'Resource'],
  'rg.lut': ['Lut', 'Texture', 'Resource'],
  'rg.vertexBuffer': ['BufferOptions', 'BufferType', 'VertexBuffer', 'Resource'],
  'rg.indexBuffer': ['BufferOptions', 'IndexBuffer', 'Resource'],
  'rg.mesh': [
    'MeshOptions',
    'VertexBuffer',
    'Resource',
    'IndexBuffer',
    'VertexLayout',
    'BufferType',
    'Mesh',
  ],
  'rg.program': ['ProgramOptions'],
  'rg.font': ['FontOptions'],
  'rg.glyphRun': ['GlyphOptions'],
  'rg.svg': ['SvgOptions'],
  'rg.path': ['PathOptions'],
  Blend: ['TextBlend', 'BlendFactor', 'BlendEquation', 'Color', 'Vec4'],
  Uniform: ['Vec2', 'Vec3', 'Vec4', 'Sampler', 'Texture', 'Resource'],
  DrawUpdate: [
    'Sampler',
    'Texture',
    'Resource',
    'Uniform',
    'Vec2',
    'Vec3',
    'Vec4',
    'Blend',
    'TextBlend',
    'BlendFactor',
    'BlendEquation',
    'Color',
  ],
  DrawOptions: [
    'DrawUpdate',
    'Sampler',
    'Texture',
    'Resource',
    'Uniform',
    'Vec2',
    'Vec3',
    'Vec4',
    'Blend',
    'TextBlend',
    'BlendFactor',
    'BlendEquation',
    'Color',
    'Mesh',
  ],
  TextStyle: ['Color', 'Vec4'],
  TextOptions: ['TextStyle', 'Color', 'Vec4', 'Vec2', 'TextBlend'],
  GlyphTransform: ['Vec2', 'Color', 'Vec4'],
  VectorOptions: ['Matrix'],
  'Pass.clear': ['Color', 'Vec4'],
  'Pass.clearColor': ['Color', 'Vec4'],
  'Pass.setDepth': ['DepthState'],
  'Pass.setRaster': ['RasterState'],
  'Pass.addDrawCell': [
    'DrawOptions',
    'DrawUpdate',
    'Sampler',
    'Texture',
    'Resource',
    'Uniform',
    'Vec2',
    'Vec3',
    'Vec4',
    'Blend',
    'TextBlend',
    'BlendFactor',
    'BlendEquation',
    'Color',
    'Mesh',
  ],
  'Pass.addTextCell': ['TextOptions', 'TextStyle', 'Color', 'Vec4', 'Vec2', 'TextBlend'],
  'Pass.addGlyphRun': ['GlyphOptions'],
  'Pass.addVectorCell': ['VectorOptions', 'Matrix'],
  'DrawCell.setUniform': ['Uniform', 'Vec2', 'Vec3', 'Vec4', 'Sampler', 'Texture', 'Resource'],
  'DrawCell.setTextures': ['Sampler', 'Texture', 'Resource'],
  'DrawCell.setBlend': ['Blend', 'TextBlend', 'BlendFactor', 'BlendEquation', 'Color', 'Vec4'],
  'DrawCell.update': [
    'DrawUpdate',
    'Sampler',
    'Texture',
    'Resource',
    'Uniform',
    'Vec2',
    'Vec3',
    'Vec4',
    'Blend',
    'TextBlend',
    'BlendFactor',
    'BlendEquation',
    'Color',
  ],
  'TextCell.setPosition': ['Vec2'],
  'TextCell.setColor': ['Color', 'Vec4'],
  'TextCell.setStyle': ['TextStyle', 'Color', 'Vec4'],
  'GlyphRun.setGlyph': ['GlyphTransform', 'Vec2', 'Color', 'Vec4'],
  'GlyphRun.setGlyphTransforms': ['GlyphTransform', 'Vec2', 'Color', 'Vec4'],
  'GlyphCell.setBlend': ['TextBlend'],
  'VectorCell.setTransform': ['Matrix'],
  GlyphCell: ['GlyphRun'],
}

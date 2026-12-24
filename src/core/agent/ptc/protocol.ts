import { labels } from '../../mediapipe/catalog'
import type { NumericArray, Pixels } from '@/core/asset/files'
import { cvConstants, type LocalMethod } from './computeManifest'
import { addComputeHelp } from './computeHelp'
import {
  definitions,
  signatures,
  type RunFailure,
  type Sdk,
  type JsonObject,
  type ArgumentIssue,
  type Shown,
} from './sdk.generated'

export type HostMethod = Exclude<keyof Sdk, 'print' | 'help'>
export type Authorize = (name: HostMethod | LocalMethod) => boolean
export type Request = {
  name: HostMethod
  args: unknown[]
  refs: (number | null)[]
  listRefs?: (number | null)[]
  timeline?: boolean
  pixels?: Pixels[]
  array?: NumericArray
  imageId?: number
  stream?: { id: string; action: 'next' | 'return' }
  writer?: { id: string; action: 'write' | 'close' | 'abort' }
}
export type Response =
  | {
      value: unknown
      ref?: number
      links?: { path: (string | number)[]; ref: number }[]
      pixels?: Pixels
      array?: NumericArray
      streamId?: string
      writerId?: string
    }
  | { error: RunFailure }
export type Execution = {
  source: string
  filename: string
  executionCount?: number
  options: JsonObject
  deadline: number
  help?: ReturnType<typeof sdkHelp>
}
export type Completion = {
  closed: boolean
  usage?: { modules: string[]; mediaBytes: number; jsBytes?: number }
  failure?: RunFailure
}
export type ToWorker =
  | { type: 'run'; generation: number; input: Execution }
  | { type: 'reply'; generation: number; id: number; response: Response }
  | { type: 'close' }
export type PrintedValue = Exclude<Shown, { type: 'image' }>
export type FromWorker = { generation: number } & (
  | { type: 'release'; refs: number[] }
  | { type: 'call'; id: number; request: Request }
  | { type: 'print'; shown: PrintedValue[] }
  | { type: 'done'; result: Completion }
)

export class PtcError extends Error {
  constructor(
    public code: RunFailure['code'],
    message: string,
    public details?: RunFailure['details'],
    public issue?: ArgumentIssue,
  ) {
    super(message)
  }
}

export function argumentError(
  parameter: string,
  value: unknown,
  expected: string,
  code: RunFailure['code'] = 'invalid_arguments',
  hint = '',
): never {
  const received =
    value === null || typeof value === 'boolean' || typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? value.slice(0, 120)
        : Array.isArray(value)
          ? 'Array(' + value.length + ')'
          : typeof value
  throw new PtcError(
    code,
    parameter + ' 收到 ' + String(received) + '，需要 ' + expected + (hint ? '。' + hint : ''),
    undefined,
    { parameter, received, expected },
  )
}

export function check(
  ok: unknown,
  message = '参数不正确',
  code: RunFailure['code'] = 'invalid_arguments',
): asserts ok {
  if (!ok) throw new PtcError(code, message)
}

export function record(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((key) => keys.includes(key)),
    '需要只包含已声明字段的对象',
  )
}

const writing =
  '父目录必须存在。文本或 JSON 新建或整篇覆盖，最多 1 MiB。对象和数组只能写 .json。不检查版本，工程撤销无法找回。错误包括 invalid_content_type、text_too_large、unsupported_extension。'
const visionHelp =
  '传 Frame 或 Mat 返回数组，传资产库视频绝对路径返回一次性同步流。30 fps 源帧 [start,stop) 默认全片，step 默认 1。逐个读取 {frame,items}，无目标时数组为空。左上原点，旋正输入像素，z 保留相对深度。无跨帧身份保证。'
const usage: Record<keyof Sdk, string> = {
  show: '每次展示一张 Frame 或 Mat，必须提供非空图注。预览长边至多 2048，图注紧随图片。\n示例 show("原始画面",frame)',
  'media.readVisual':
    '资产图片和 {attachmentId} 不传帧号。视频须传 30 fps 源帧。默认返回 RGBA Frame。仅未旋转的原尺寸资产库视频可传第三参 {pixelFormat:"gray8"}，从 I420 或 NV12 原样读取 Y 平面为 Gray8 Mat。时间轴使用 media.TIMELINE 和工程帧。\n示例 const f=media.readVisual("/影片.mp4",15); show("第 15 帧",f)',
  'fs.glob':
    '相对目录匹配 *、?、**、{a,b}，模式最长 200 字符。默认从 / 递归，include 默认 files，limit 为 1–500，默认 100。\n示例 print(fs.glob("**/*"))',
  'fs.grep':
    '逐行搜索正则，模式最长 200 字符。默认从 / 递归、忽略大小写、返回 content。contextLines 0–3 默认 0，maxMatches 1–200 默认 50，timeoutMs 1000–15000 默认 8000。\n示例 print(fs.grep("TODO",{outputMode:"count"}))',
  'fs.stat': '只读文件元数据。\n示例 print(fs.stat("/数据.npy"))',
  'fs.importAttachment':
    '只接受本会话用户附件 ID。\n示例 print(fs.importAttachment(options.attachmentId))',
  'fs.mkdir':
    'parents:true 补建普通父目录。type:"custom-effect" 创建空白效果包。\n示例 fs.mkdir("/结果")',
  'fs.move': '字符串指定完整新路径，路径数组指定目标目录。\n示例 fs.move(["/a.txt"],"/结果")',
  'fs.delete':
    '直接删除，非空目录需 recursive:true。媒体和递归删除可能不可撤销。\n示例 print(fs.delete("/old",{dryRun:true}))',
  'fs.createVideo':
    '只新建 .webm 无声视频，VP9、30 fps，逐帧写入同尺寸画面。pixelFormat 默认 "rgba"，普通视频采用高质量有损编码。保存蒙版用 "gray8"，自动无损编码，只接受单通道 Gray8 Mat。尺寸或模式不可用时抛 unavailable。必须本次脚本内 close 提交，否则自动中止。\n示例 const w=fs.createVideo("/a.webm",{width:640,height:360,fps:30});w.write(frame);print(w.close())',
  'fs.readArray': '读取 NPY 成独立数组。\n示例 print(np.mean(fs.readArray("/x.npy")))',
  'project.get': '读取工程名、描述和画布设置。\n示例 print(project.get())',
  'time.code2frame':
    '时间码固定使用 HH:MM:SS+FF 格式。\n示例 print(time.code2frame("00:00:01+15")) // 45',
  'time.code2second':
    '时间码固定使用 HH:MM:SS+FF 格式。\n示例 print(time.code2second("00:00:01+15")) // 1.5',
  'time.frame2code': '非负整数帧转时间码，小时最多两位。\n示例 print(time.frame2code(45))',
  'time.frame2second': '帧号除以 30。\n示例 print(time.frame2second(45))',
  'time.second2frame': '非负秒数乘以 30，四舍五入。\n示例 print(time.second2frame(1.5))',
  'time.second2code': '非负秒数转到最近帧的时间码。\n示例 print(time.second2code(1.5))',
  'time.resolveCut':
    '按音视频快照的变速比例换算绝对帧。端点可换算，不可切分。\n示例 print(time.resolveCut(state.c,"source",45))',
  'timeline.addTrack':
    '索引从底层 0 开始，默认在最上层新增。\n示例 print(timeline.addTrack("video"))',
  'timeline.updateTrack':
    '以轨道原始快照校验更新字段。音轨不能写 visible。\n示例 print(timeline.updateTrack(state.t,{muted:true}))',
  'timeline.moveTrack':
    '传轨道快照和新的索引，底层为 0。\n示例 print(timeline.moveTrack(state.t,0))',
  'timeline.removeTrack':
    '删除轨道及其全部片段，不删除资产。最后一条轨道不可移除。\n示例 print(timeline.removeTrack(state.t))',
  'clip.move': '保持时长，可同时换到兼容轨道。\n示例 print(clip.move(state.c,{start:30}))',
  'clip.remove':
    '传非空原始快照数组，按 ID 去重。保留资产文件。\n示例 print(clip.remove([state.c]))',
  'project.update':
    '传 project.get() 原始快照，校验变更前的字段，尺寸上限 7680×4320。\n示例 print(project.update(project.get(),{name:"新工程"}))',
  'timeline.tracks': '按从底层到顶层的顺序查询。\n示例 print(timeline.tracks({includeClips:true}))',
  'timeline.insert':
    '传资产绝对路径、轨道和工程起始帧。效果包默认 90 帧。\n示例 print(timeline.insert("/a.png",{trackId:options.trackId,start:0}))',
  'clip.update': '传原始快照和叶子路径。\n示例 print(clip.update(state.c,{"visual.rotation":15}))',
  'clip.resize': '媒体只能调整一侧边界。\n示例 print(clip.resize(state.c,{stop:120}))',
  'effects.compile':
    '按包根目录编译工程内已有实例。编写效果模块先查 help("effect-js")。\n示例 print(effects.compile("/柔光"))',
  help: '省略名称返回索引。传模块、成员或类型名称查询详情。list 列出全部成员，types 列出类型，all 返回本轮完整文档，较长。未知名称抛 unavailable。\n示例 print(help("clip.get"))',
  print:
    '参数间加一个空格，末尾换行。print() 输出空行。字符串保留原文，对象和数组输出紧凑 JSON。数组句柄只显示元数据。非法数值、undefined、循环引用或不可无损序列化时抛 not_serializable。\n示例 print("数量", 3)',
  save: writing + '\n示例 print(save("/报告.json", {count: 1}))',
  'fs.write':
    writing +
    ' 图像与数组仅新建 PNG、JPG、WebP、NPY，不覆盖。文本支持 txt、md、json、js、glsl、vert、frag 和 SVG 源码。\n示例 print(fs.write("/报告.json", {frames: []}))',
  'fs.writeText': writing + ' 仅接受字符串。\n示例 fs.writeText("/说明.md", "正文")',
  'fs.readText':
    '默认读全文，offset 从 1 开始，limit 默认读到末尾，保留换行。文件缺失抛 path_not_found。\n示例 print(fs.readText("/说明.md", {limit: 10}))',
  'timeline.clips':
    '默认按轨道及起点列出所有片段。时间筛选为与 [start, stop) 相交，默认从 0 至末尾。错误包括 invalid_range、track_not_found。\n示例 print(timeline.clips({mediaType:"video"}))',
  'clip.get':
    '默认读取片段的全部适用属性，groups: [] 只取基础字段。片段缺失抛 clip_not_found。请保留原对象作为快照。\n示例 state.c = clip.get(options.clipId)',
  'clip.split':
    '使用原始快照。切点为源或工程绝对帧，非空，去重排序，换算后两侧均须在片段内部且严格递增。可一次撤销。错误包括 invalid_snapshot、clip_changed、invalid_split_time。\n示例 print(clip.split(state.c, {timeBase:"timeline", frames:[60]}))',
  'ai.detectFaces':
    visionHelp +
    '短距人脸检测，minScore 默认 0.5，范围 0–1。按分数降序返回框和面部定位点。\n示例 const f=media.readVisual("/影片.mp4",0); try{print(ai.detectFaces(f)[0]?.box ?? null)}finally{cv.release(f)}',
  'ai.detectObjects':
    visionHelp +
    '按分数降序返回物体框，可交给 ai.trackSubject。index 为模型标签表中的原始索引，未知为 -1。minScore 默认 0.5，范围 0–1。maxResults 默认 10。categories 默认全部，可选标签 ' +
    labels.join('、') +
    '。\n示例 for(const {frame,items} of ai.detectObjects("/影片.mp4",{categories:["person"],step:10})){print(frame,items.length);break}',
  'ai.faceLandmarks':
    visionHelp +
    '每张脸 478 点。maxFaces 默认 1。blendshapes 和 transformationMatrix 默认关闭，可选表情系数和变换矩阵。\n示例 const f=media.readVisual("/照片.png"); try{print(ai.faceLandmarks(f,{blendshapes:true})[0]?.blendshapes?.[0] ?? null)}finally{cv.release(f)}',
  'ai.poseLandmarks':
    visionHelp +
    '每人 33 点。maxPoses 默认 1，world 默认关闭，开启后返回米制世界坐标。\n示例 for(const {frame,items} of ai.poseLandmarks("/影片.mp4",{step:5})){print(frame,items[0]?.points[0] ?? null);break}',
  'ai.handLandmarks':
    visionHelp +
    '每只手 21 点。maxHands 默认 2，world 默认关闭，开启后返回米制世界坐标。左右手按人物自身，镜像素材会反转，分类可能缺失。\n示例 for(const {items} of ai.handLandmarks("/影片.mp4")){print(items[0]?.points[8] ?? null);break}',
  'ai.holisticLandmarks':
    visionHelp +
    '单人联动，face、pose、leftHand、rightHand 缺失时为 null。blendshapes 和 world 默认关闭，可选表情系数及身体、双手各自的米制坐标。\n示例 for(const {frame,items} of ai.holisticLandmarks("/影片.mp4")){print(frame,items[0]?.rightHand?.points[8] ?? null);break}',
  'ai.selectSubject':
    '在 Frame 或 Mat 上用原图像素点选。至少一个前景点（label 默认 1）或 [x,y,width,height] 框，可加排除点（label 0）。fast 默认 Tiny，precise 用 B+。返回原尺寸二值 Gray8 mask、候选 score 和可空 box。跟踪时使用旋正原素材帧。即使 box 为空也要释放 mask。\n示例 const img=media.readVisual("/影片.mp4",60); const {box,mask}=ai.selectSubject(img,{points:[{x:320,y:180}]}); cv.release(mask); cv.release(img); print(box)',
  'ai.segmentPortrait':
    '只读资产库视频，默认 RVM MobileNetV3。30 fps 源帧 [start,stop) 默认全片。按升序返回原尺寸 Gray8 人像蒙版，0–255 保留透明度。仅本次脚本内迭代一次，可 break，每帧须释放。\n示例 for(const {mask} of ai.segmentPortrait("/影片.mp4",{start:60,stop:61})){try{show("人像",mask)}finally{cv.release(mask)}}',
  'ai.segmentSubject':
    '只读资产库视频，30 fps 源帧 [start,stop) 默认全片。必传区间内的 frame 和同帧原尺寸非空二值 Gray8 mask（仅 0、255）。点选或框选请先用 ai.selectSubject。输入蒙版保留到迭代结束并释放。fast 默认 EdgeTAM，precise 用 B+。先倒推再升序交付，锚帧只出现一次。仅本次脚本内迭代一次，可 break，每帧须释放。\n示例 const path="/影片.mp4", img=media.readVisual(path,0); const seed=ai.selectSubject(img,{box:[20,20,60,80]}).mask; cv.release(img); try{for(const {frame,mask} of ai.segmentSubject(path,{frame:0,stop:3,mask:seed})){try{show("主体 "+frame,mask)}finally{cv.release(mask)}}}finally{cv.release(seed)}',
  'ai.trackSubject':
    '在资产库视频上从 frame 的 box=[x,y,width,height] 跟踪。左上原点，旋转校正后的原图像素。30 fps 源帧区间 [start,stop) 默认整个视频，必须包含 frame。direction 默认 both，从该帧分别向两侧跟踪，forward 向 stop-1，backward 向 start。model 默认 tgtrack-s224，可选 tgtrack-b384。stopBelow 取值 0 到 1，默认 0.35，0 关闭。每个方向连续 3 帧 score < stopBelow 时独立停止，达到阈值就重新计数。按帧升序返回连续的 {frame,box,score} 数组，保留触发停止的 3 帧，起点仅一次且 score=1。检查首尾 frame 和 score，按需重新选框。自行处理平滑、映射和保存。可用 fs.write 写入效果包清单声明的 JSON，效果 setup 用 rg.loadJSON 读取。\n示例 const rows=ai.trackSubject("/影片.mp4",{frame:60,box:[100,50,80,120],start:0,stop:120}); print(rows[0].frame,rows.at(-1).frame)',
  'ai.detectScenes':
    '只分析视频快照，返回有序源帧。无切点返回空数组。片段变化抛 clip_changed，检测失败抛 analysis_failed。\n示例 const c=clip.get(options.clipId); const cuts=ai.detectScenes(c); if(cuts.frames.length) print(clip.split(c,cuts))',
}

const names = Object.keys(signatures) as (keyof Sdk)[]
type Codecs = { image: readonly string[]; video: readonly string[] }
export function sdkHelp(allow: Authorize, codecs?: Codecs) {
  const visible = names.filter(
    (name) =>
      name === 'print' ||
      name === 'help' ||
      (allow(name) &&
        (name !== 'fs.createVideo' || !codecs || codecs.video.includes('media.webm'))),
  )
  const pages: Record<string, string> = Object.create(null)
  const local = addComputeHelp(pages, allow)
  const modules = [...new Set(local.map((n) => n.split('.')[0]))]
  const index =
    'options 为本次参数，state 在同一会话跨轮共享。已开放 ' + [...visible, ...modules].join('、')
  pages.state = `state 在同一会话内跨轮共享，最终回复、ask_user 和切换聊天均保留。环境重置后变量、函数和句柄失效，按需重读工程。需要跨刷新保留的内容可写入资产库。
用 debug.memory() 检查占用，及时用 cv.release 和 np.release 释放不用的图像、数组，用 delete 移除引用。
可用 state.fn 管理函数。动态调用 state.fn.name(...)，显式传配置，避免闭包保留旧 options 或已释放句柄。缓存轻量中间值，依赖变化后仅重算受影响部分。不要继续用已释放的资源。
示例 state.fn ??= {}; state.config={weight:2}; state.fn.score=(c,cfg)=>c.x*cfg.weight; state.fn.rank=(rows,cfg)=>rows.map(c=>state.fn.score(c,cfg)); state.rows=[{x:3}]; print(state.fn.rank(state.rows,state.config))
后续脚本可只替换评分函数或调参。state.fn.score=(c,cfg)=>c.x+cfg.weight; state.config.weight=4; print(state.fn.rank(state.rows,state.config))`
  pages.options =
    'options 是本次 run_js 传入的 JSON 对象，默认 {}。每次调用使用本次参数。\n示例 print(options)'
  for (const name of visible) {
    const { signatures: forms, types } = signatures[name]
    let description = usage[name]
    const methods: string[] = forms.map((s) => name + s)
    const declarations: Record<string, string> = Object.fromEntries(
      types.map((t) => [t, definitions[t]!]),
    )
    if (codecs && name === 'fs.write') {
      const index = methods.findIndex((s) => s.includes('value: DisplayImage'))
      if (!codecs.image.length) {
        methods.splice(index, 1)
        for (const key of ['DisplayImage', 'Frame', 'ImageMat']) delete declarations[key]
      } else
        methods[index] = methods[index]!.replace(
          /'media\.png'[^>]+/,
          codecs.image.map((f) => "'" + f + "'").join(' | '),
        )
      description = description.replace(
        'PNG、JPG、WebP、',
        codecs.image.map((f) => f.slice(6) + '、').join(''),
      )
    }
    for (const [key, definition] of Object.entries(declarations)) pages[key] ??= definition
    pages[name] = [...methods, description, ...Object.values(declarations)].join('\n')
    if (name.includes('.')) {
      const module = name.split('.')[0]!
      pages[module] = visible.filter((n) => n.startsWith(module + '.')).join('、')
    }
  }
  if (pages['media.readVisual'])
    pages['media.TIMELINE'] =
      '读取时间轴画面的只读常量，帧号为工程绝对帧。\n示例 const frame=media.readVisual(media.TIMELINE,0)'
  if (pages.VideoWriter) {
    pages['VideoWriter.write'] =
      'writer.write(frame: DisplayImage): void\n传入与创建尺寸相同的一帧。pixelFormat 为 "gray8" 时只接受 Gray8 Mat。仅当前脚本内有效。\n示例 writer.write(frame)\n' +
      pages.DisplayImage
    pages['VideoWriter.close'] =
      'writer.close()\n提交 WebM / VP9 视频并返回编码结果。\n示例 print(writer.close())\n' +
      pages.VideoWriter +
      '\n' +
      pages.EncodedWriteResult
    pages['VideoWriter.abort'] = 'writer.abort(): void\n放弃未提交的视频。\n示例 writer.abort()'
  }
  const entries = Object.keys(pages)
  pages.types = entries
    .filter((n) => /^[A-Z]/.test(n) && !n.includes('.'))
    .sort()
    .join('、')
  const members = [
    ...visible,
    ...local,
    ...Object.keys(cvConstants).map((n) => 'cv.' + n),
    'state',
    'options',
    'media.TIMELINE',
    'VideoWriter.write',
    'VideoWriter.close',
    'VideoWriter.abort',
  ]
  pages.list = members.filter((n) => Object.hasOwn(pages, n)).join('、')
  return {
    index:
      index +
      '。help("list") 列所有成员，help("types") 列类型，传具体名称查详情，help("all") 返回完整文档。' +
      (pages['effects.compile'] ? '独立渲染环境的文档查 help("effect-js")。' : ''),
    pages,
  }
}

/** 仅显式读取全量文档时拼接。方法页已包含引用的类型。 */
export function sdkDocument({ index, pages }: ReturnType<typeof sdkHelp>) {
  const typeNames = new Set(pages.types!.split('、'))
  return [
    index,
    ...Object.entries(pages)
      .filter(([key]) => key !== 'list' && !typeNames.has(key))
      .map(([key, value]) => '## ' + key + '\n' + value),
  ].join('\n\n')
}

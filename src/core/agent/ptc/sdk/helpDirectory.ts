import type { Authorize } from '../shared/protocol'
import { hostMethods, localMethods } from '../shared/capabilitySnapshot'
import { shortForms, type Sdk } from '../shared/sdk.generated'

const modules = {
  global: '全局函数与脚本参数',
  project: '工程信息与设置',
  time: '帧、秒与时间码转换',
  fs: '资产文件系统',
  timeline: '时间轴与轨道',
  clip: '片段查询与编辑',
  media: '素材与时间轴画面',
  effects: '效果包管理',
  ai: '分镜、视觉与音乐分析',
  cv: '图像处理',
  np: '数值计算',
  debug: '本地调试',
  types: '类型定义',
  'effect-js': '自定义效果编程指南与渲染接口',
}

const summaries: Record<keyof Sdk, string> = {
  help: '按目录或名称查询帮助',
  outputText: '输出文本或 JSON',
  outputImage: '展示带图注的预览图',
  'project.get': '读取工程信息',
  'project.update': '更新工程设置',
  'time.code2frame': '时间码转帧号',
  'time.code2second': '时间码转秒',
  'time.frame2code': '帧号转时间码',
  'time.frame2second': '帧号转秒',
  'time.second2code': '秒转时间码',
  'time.second2frame': '秒转帧号',
  'time.resolveCut': '换算素材与工程切点',
  'fs.glob': '按路径匹配文件',
  'fs.grep': '检索文件正文',
  'fs.stat': '查询文件元数据',
  'fs.readText': '读取文本',
  'fs.write': '写入资产',
  'fs.writeText': '写入文本',
  'fs.mkdir': '新建目录或效果包',
  'fs.move': '移动或重命名',
  'fs.importAttachment': '导入会话图片',
  'fs.delete': '预览删除或执行删除',
  'fs.createVideo': '创建视频写入器',
  'fs.readArray': '读取数值数组',
  'timeline.tracks': '查询轨道',
  'timeline.clips': '查询片段',
  'timeline.addTrack': '添加轨道',
  'timeline.updateTrack': '更新轨道',
  'timeline.moveTrack': '调整轨道顺序',
  'timeline.removeTrack': '删除轨道及其片段',
  'timeline.insert': '插入素材或效果包',
  'clip.get': '读取片段快照',
  'clip.update': '更新片段属性',
  'clip.move': '移动片段',
  'clip.resize': '调整片段边界',
  'clip.split': '切分片段',
  'clip.remove': '移除片段',
  'effects.compile': '编译效果包实例',
  'media.readVisual': '读取图片或视频帧',
  'ai.detectBeats': '检测源帧节拍与重拍',
  'ai.analyzeMusic': '分析整首音乐结构与剪辑锚点',
  'ai.detectScenes': '检测镜头切点',
  'ai.selectSubject': '点选或框选主体',
  'ai.segmentPortrait': '生成人像蒙版',
  'ai.segmentSubject': '跟踪并分割指定主体',
  'ai.trackSubject': '跟踪主体框',
  'ai.detectFaces': '检测人脸',
  'ai.detectObjects': '检测物体',
  'ai.faceLandmarks': '人脸关键点与表情',
  'ai.poseLandmarks': '身体关键点',
  'ai.handLandmarks': '手部关键点',
  'ai.holisticLandmarks': '全身联动关键点',
}

// 共享类型按含义归类，避免授权变化时同一类型在目录间移动。
const typeGroups = {
  common: 'Int Nat PositiveInt NonEmpty JsonObject JsonValue Point Size',
  project: 'Project ProjectChanges PresetKey Canvas CanvasChange',
  time: 'FrameNo TimeBase Timecode Seconds CutPosition',
  fs: 'Path Revision Family GlobOptions Entry GlobResult GrepOptions LineHit FileHit Scan GrepResult TextFormat VideoFormat AudioFormat ImageFormat MediaInfo ArrayInfo AssetCapability FileStat ReadTextOptions TextRead TextWrite TextWriteResult EncodedWriteResult MkdirOptions CreatedDirectory Moved DeleteEntry TimelineRef DeletePreview DeleteResult VideoWriter',
  timeline:
    'TrackId TrackType Track TrackWithClips Overlap ClipRange MediaRef EffectRef ClipRef RangeFilter TrackQuery ClipQuery TrackChanges RemovedTrack InsertAt MediaInsert EffectInsert',
  clip: 'ClipId ClipKind ClipGroup GetClipOptions ClipBase TimedRange VideoClip AudioClip ImageClip EffectClip TimedClip Clip FullClip BlendMode Visual Audio MediaChanges MoveClipOptions OneBoundary EffectBounds Cuts RemovedClips',
  effects:
    'ParamOption ParamDefinition ParamValue EffectProperties EffectChanges CompileFailure CompileResult',
  media: 'AttachmentId MediaType TimelineSource ImageAttachment Frame DisplayImage ImageMat',
  ai: 'BeatDetection MusicAnalysis SceneCuts SubjectPoint SubjectBox SubjectQuality SubjectPrompt SubjectSelection MaskStream SourceRange PortraitOptions SubjectOptions TrackingOptions SubjectSample VisionRange VisionStream VisionPoint VisionWorldPoint VisionShape VisionMatrix FaceHit ObjectHit FaceMesh BodyPart HandMesh HolisticPerson FaceDetectOptions ObjectDetectOptions FaceMeshOptions PoseMeshOptions HandMeshOptions HolisticOptions',
  cv: 'Gray8 Color Rect Component Contour KeyPoint CircleOptions',
  np: 'NDArrayRef Shape NumericList DType',
  debug: 'DebugPreview DebugMemory',
}

const groups = new Map<string, (keyof Sdk)[]>()
for (const name of Object.keys(shortForms) as (keyof Sdk)[]) {
  const group = name.includes('.') ? name.split('.')[0]! : 'global'
  if (!groups.has(group)) groups.set(group, [])
  groups.get(group)!.push(name)
}

export function methodDirectory(group: string, visible: (name: keyof Sdk) => boolean) {
  const names = groups.get(group)?.filter(visible)
  if (!names?.length) return
  const lines = names.map((name) => name + '(' + shortForms[name] + ') · ' + summaries[name])
  if (group === 'global') lines.push('options · 本次脚本参数')
  if (group === 'media') lines.push('media.TIMELINE · 时间轴画面来源')
  if (group === 'fs' && visible('fs.createVideo')) lines.push('VideoWriter · 视频写入器方法')
  return lines.join('\n')
}

export function typeDirectory(name: string, visible: (type: string) => boolean) {
  if (name === 'types') {
    const keys = Object.keys(typeGroups) as (keyof typeof typeGroups)[]
    return keys
      .filter((key) => typeGroups[key].split(' ').some(visible))
      .map((key) => 'types.' + key + ' · ' + (key === 'common' ? '基础类型' : modules[key]))
      .join('\n')
  }
  const key = name.slice('types.'.length) as keyof typeof typeGroups
  if (!Object.hasOwn(typeGroups, key)) return
  const names = typeGroups[key].split(' ').filter(visible)
  return names.length ? names.sort().join('、') : undefined
}

/** 模型只需要可见目录，正文和设备探测留给脚本运行时。 */
export function modelDirectory(allow: Authorize) {
  const groups = new Set(['global', 'types'])
  for (const name of [...hostMethods, ...localMethods]) {
    if (!allow(name)) continue
    if (name === 'effects.compile') groups.add('effect-js')
    if (name.includes('.')) groups.add(name.split('.')[0]!)
  }
  return Object.entries(modules)
    .filter(([name]) => groups.has(name))
    .map(([name, label]) => name + ' · ' + label)
    .join('\n')
}

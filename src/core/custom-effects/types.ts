import type { SmoothingSettings } from '@/core/tracking/smoothingConfig'
import type { Raw } from 'vue'
import type { HostTextureBinding } from './runtime/render-graph/types'
import type { CustomEffectInstance } from './CustomEffectInstance'
import type { PinnedSubjectTracks } from './subjectTracks'

/** 素材库中自定义效果目录的类型标识。 */
export const CUSTOM_EFFECT_DIRECTORY_TYPE = 'custom-effect'

/** 自定义效果运行时。 */
export const CUSTOM_EFFECT_RUNTIME = 'js-render-graph' as const

/** 宿主注入的主屏输入纹理名。 */
export const CUSTOM_EFFECT_MAIN_INPUT = 'MAIN_INPUT' as const

/** 效果项拖入时间轴时使用的默认时长（帧）。 */
export const CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES = 90

export interface CustomEffectConfig {
  schemaVersion: 3
  entry: string
  /**
   * 必填的文件清单，只能包含效果包内的相对路径。组装时只加载清单内文件，
   * `config.json` 由宿主隐式加载。`entry` 必须包含在清单中。
   */
  files: string[]
  /** 效果包参数定义；新建时间轴项时使用 default 初始化 effectParams。 */
  params?: Record<string, CustomEffectParamDefinition>
}

export interface SubjectTrackBinding extends SmoothingSettings {
  clipId: string
  subjectTrackId?: string
}

export type CustomEffectParamValue = string | number | boolean | SubjectTrackBinding

export type SubjectTrackSample =
  | { assigned: boolean; active: false }
  | {
      assigned: true
      active: true
      u: number
      v: number
      width: number
      height: number
      rotation: number
    }

export interface EffectSubjectTracks {
  current: Record<string, SubjectTrackSample>
  sampleAt: (key: string, frame: number) => SubjectTrackSample
}

/**
 * 效果参数在属性面板中使用的控件类型。
 *
 * `texture` 是纹理槽位：参数值是时间轴片段 id，宿主动态解析为 external texture。
 */
export type CustomEffectParamType =
  | 'number'
  | 'angle'
  | 'boolean'
  | 'enum'
  | 'text'
  | 'texture'
  | 'subjectTrack'

export interface CustomEffectParamOption {
  value: string
  label?: string
}

/** config.json 中的参数定义。 */
export interface CustomEffectParamDefinition {
  type: CustomEffectParamType
  /** subjectTrack 禁止默认值，texture 可省略，其余类型必填。 */
  default?: string | number | boolean
  label?: string
  description?: string
  /** number / angle 的取值范围。 */
  min?: number
  max?: number
  /** number / angle 的拖动步长。 */
  step?: number
  /** number / angle 的显示精度，0-6 位小数。 */
  precision?: number
  /** angle 默认使用 °。 */
  unit?: string
  /** enum 的可选项。 */
  options?: CustomEffectParamOption[]
}
/** 解码后的效果包。相对路径使用 `/` 分隔，不包含目录前缀。 */
export interface CustomEffectPackage {
  directoryId: string
  directoryPath?: string
  config: CustomEffectConfig
  files: Record<string, string | Uint8Array>
}

/** 效果包级重新编译的汇总结果。 */
export interface CustomEffectCompileResult {
  /** 仅供离屏渲染器复用本次预览重编译的文件快照。 */
  snapshot?: CustomEffectPackage
  directoryId: string
  compiledItemIds: string[]
  failures: Array<{ itemId: string; message: string }>
}

export type RecompilePreviewPackage = (
  directoryId: string,
  trigger: 'manual' | 'offscreen',
) => Promise<CustomEffectCompileResult>

export interface CustomEffectTimelineItemRuntime {
  isInitialized: boolean
  /** 同包片段共享。手动重编译、离屏重编译读到新内容或编译失败时更新。 */
  recompileId?: string
  effectInstance?: Raw<CustomEffectInstance>
  error?: string
  /**
   * 该效果包 `config.json` 中声明为 `texture` 的参数名，编译时写入。
   *
   * 派生状态：不入项目文件，重新编译时先清空再写。渲染、拖放校验和属性面板都读它，
   * 因此这几处不需要再自己读 `config.json`。
   */
  slotParamKeys?: readonly string[]
  smoothingPreview?: { key: string; settings: SmoothingSettings }
  subjectTrackParamKeys?: readonly string[]
  /** 仅在离屏快照中持有已校验的轨迹和尺寸。 */
  pinnedSubjectTracks?: PinnedSubjectTracks
}

/** 工程整数帧，左闭右开 [start, end)。 */
export interface CustomEffectTimeRange {
  timelineStartTime: number
  timelineEndTime: number
}

export interface CustomEffectTiming {
  timelineFrame: number
  frame: number
  durationFrames: number
  fps: number
  time: number
  duration: number
  progress: number
}

/**
 * 时间轴上的自定义效果项。
 *
 * 效果项与媒体项并列保存，不进入媒体 Meta、解码和 ready DAG。
 * 相同效果包被多次使用时，每个项拥有独立 runtime。
 */
export interface CustomEffectTimelineItemData {
  readonly id: string
  readonly itemKind: 'custom-effect'

  effectDirectoryId: string
  trackId: string

  timelineStatus: 'ready' | 'loading' | 'error'
  timeRange: CustomEffectTimeRange

  effectParams?: Record<string, unknown>

  runtime: CustomEffectTimelineItemRuntime
}

/** 单个纹理槽位在当前帧的状态，透传给 JavaScript 的 `ctx.slots[key]`。 */
export interface CustomEffectSlotState {
  /** 槽位是否绑定了一个可解析的时间轴片段（不要求这一帧有画面）。 */
  assigned: boolean
  /** 这一帧槽位是否有可用纹理；false 时采样到 1×1 透明黑。 */
  active: boolean
  /** 槽位纹理尺寸（媒体朝向修正之后）；fallback 时为 1。 */
  width: number
  height: number
}

/** 一帧内某个效果项解析出的槽位纹理与状态。 */
export interface CustomEffectSlotBindings {
  /** key 为槽位参数名；和 MAIN_INPUT 一起进入同一个 hostTextures 命名空间。 */
  hostTextures: Map<string, HostTextureBinding>
  states: Record<string, CustomEffectSlotState>
}

export interface CustomEffectRenderRequest {
  inputTexture: WebGLTexture
  outputFramebuffer: WebGLFramebuffer | null
  width: number
  height: number
  timing: CustomEffectTiming
  params: Record<string, unknown>
  subjectTracks?: EffectSubjectTracks
  slots: CustomEffectSlotBindings
}

export type CustomEffectInstanceStatus = 'idle' | 'compiling' | 'ready' | 'error'

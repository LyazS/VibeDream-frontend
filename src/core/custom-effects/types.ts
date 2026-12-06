import type { Raw } from 'vue'
import type { UnifiedTimeRange } from '@/core/types/timeRange'
import type { CustomEffectInstance } from './CustomEffectInstance'

/** 素材库中自定义效果目录的类型标识。 */
export const CUSTOM_EFFECT_DIRECTORY_TYPE = 'custom-effect'

/** 首版固定使用的效果运行时。 */
export const CUSTOM_EFFECT_RUNTIME = 'lua-render-graph' as const

/** 宿主注入的主屏输入纹理名。 */
export const CUSTOM_EFFECT_MAIN_INPUT = 'MAIN_INPUT' as const

/** 效果项拖入时间轴时使用的默认时长（帧）。 */
export const CUSTOM_EFFECT_DEFAULT_DURATION_FRAMES = 90

export interface CustomEffectConfig {
  schemaVersion: 1
  entry: string
  /**
   * 必填的文件清单，只能包含效果包内的相对路径。组装时只加载清单内文件，
   * `config.json` 由宿主隐式加载。`entry` 必须包含在清单中。
   */
  files: string[]
  /** 效果包参数定义；新建时间轴项时使用 default 初始化 effectParams。 */
  params?: Record<string, CustomEffectParamDefinition>
}

/** config.json 中允许声明的参数值类型。 */
export type CustomEffectParamValue = string | number | boolean

/** 效果参数在属性面板中使用的控件类型。 */
export type CustomEffectParamType = 'number' | 'angle' | 'boolean' | 'enum' | 'text'

export interface CustomEffectParamOption {
  value: string
  label?: string
}

/** config.json 中的参数定义。 */
export interface CustomEffectParamDefinition {
  type: CustomEffectParamType
  default: CustomEffectParamValue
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
  config: CustomEffectConfig
  files: Record<string, string | Uint8Array>
}

/** 效果包级手动重新编译的汇总结果。 */
export interface CustomEffectCompileResult {
  directoryId: string
  compiledItemIds: string[]
  failures: Array<{ itemId: string; message: string }>
}

export interface CustomEffectTimelineItemRuntime {
  isInitialized: boolean
  effectInstance?: Raw<CustomEffectInstance>
  error?: string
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
  timeRange: UnifiedTimeRange

  effectParams?: Record<string, unknown>

  runtime: CustomEffectTimelineItemRuntime
}

export interface CustomEffectRenderRequest {
  inputTexture: WebGLTexture
  outputFramebuffer: WebGLFramebuffer | null
  width: number
  height: number
  progress: number
  frame: number
  fps: number
  params: Record<string, unknown>
}

export type CustomEffectInstanceStatus = 'idle' | 'compiling' | 'ready' | 'error'

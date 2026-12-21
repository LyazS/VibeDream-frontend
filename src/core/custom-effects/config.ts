import { validStrength } from '@/core/tracking/smoothingConfig'
import type {
  CustomEffectConfig,
  CustomEffectParamDefinition,
  CustomEffectParamOption,
  CustomEffectParamType,
  CustomEffectParamValue,
  SubjectTrackBinding,
} from './types'
import { isReservedExternalTextureName } from './textureSlots'

const PARAM_TYPES: readonly CustomEffectParamType[] = [
  'number',
  'angle',
  'boolean',
  'enum',
  'text',
  'texture',
  'subjectTrack',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function normalizeOptions(key: string, value: unknown): CustomEffectParamOption[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`config.json: params.${key}.options 必须是非空数组`)
  }

  const options: CustomEffectParamOption[] = []
  const seen = new Set<string>()
  for (const option of value) {
    let normalized: CustomEffectParamOption
    if (typeof option === 'string' && option.trim()) {
      normalized = { value: option }
    } else if (isRecord(option) && typeof option.value === 'string' && option.value.trim()) {
      normalized = {
        value: option.value,
        ...(typeof option.label === 'string' && option.label.trim() ? { label: option.label } : {}),
      }
    } else {
      throw new Error(`config.json: params.${key}.options 包含无效选项`)
    }

    if (seen.has(normalized.value)) {
      throw new Error(`config.json: params.${key}.options 存在重复值: ${normalized.value}`)
    }
    seen.add(normalized.value)
    options.push(normalized)
  }
  return options
}

function normalizeParamDefinition(key: string, value: unknown): CustomEffectParamDefinition {
  if (!isRecord(value)) {
    throw new Error(`config.json: params.${key} 必须是参数定义对象`)
  }

  const rawType = value.type
  if (typeof rawType !== 'string' || !PARAM_TYPES.includes(rawType as CustomEffectParamType)) {
    throw new Error(`config.json: params.${key}.type 不受支持`)
  }
  const type = rawType as CustomEffectParamType

  let defaultValue: CustomEffectParamDefinition['default']
  if (type === 'subjectTrack') {
    if ('default' in value) throw new Error(`config.json: params.${key} 不能声明轨迹 default`)
  } else if (type === 'texture') {
    if (value.default !== undefined && typeof value.default !== 'string') {
      throw new Error(`config.json: params.${key}.default 必须是字符串`)
    }
    if (isReservedExternalTextureName(key)) {
      throw new Error(
        `config.json: params.${key} 不能使用宿主保留的纹理名（MAIN_INPUT 或 __ 前缀）`,
      )
    }
    defaultValue = typeof value.default === 'string' ? value.default.trim() : ''
    if (defaultValue.length > 0) {
      throw new Error(`config.json: params.${key}.default 只能是空字符串（槽位默认未绑定）`)
    }
  } else {
    if (!('default' in value)) {
      throw new Error(`config.json: params.${key}.default 不能为空`)
    }
    const raw = value.default
    if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') {
      throw new Error(`config.json: params.${key}.default 必须是字符串、数字或布尔值`)
    }
    if (typeof raw === 'number' && !Number.isFinite(raw)) {
      throw new Error(`config.json: params.${key}.default 必须是有限数字`)
    }
    defaultValue = raw
  }

  if (
    (type === 'number' || type === 'angle') &&
    (typeof defaultValue !== 'number' || !Number.isFinite(defaultValue))
  ) {
    throw new Error(`config.json: params.${key}.default 必须是有限数字`)
  }
  if (type === 'boolean' && typeof defaultValue !== 'boolean') {
    throw new Error(`config.json: params.${key}.default 必须是布尔值`)
  }
  if (type === 'enum' && typeof defaultValue !== 'string') {
    throw new Error(`config.json: params.${key}.default 必须是字符串`)
  }
  if (type === 'text' && typeof defaultValue !== 'string') {
    throw new Error(`config.json: params.${key}.default 必须是字符串`)
  }

  const definition: CustomEffectParamDefinition = { type }
  if (defaultValue !== undefined) definition.default = defaultValue

  if (value.label !== undefined) {
    if (typeof value.label !== 'string') {
      throw new Error(`config.json: params.${key}.label 必须是字符串`)
    }
    if (value.label.trim()) definition.label = value.label
  }
  if (value.description !== undefined) {
    if (typeof value.description !== 'string') {
      throw new Error(`config.json: params.${key}.description 必须是字符串`)
    }
    if (value.description.trim()) definition.description = value.description
  }
  if (type === 'number' || type === 'angle') {
    if (value.min !== undefined) {
      if (!isFiniteNumber(value.min)) {
        throw new Error(`config.json: params.${key}.min 必须是有限数字`)
      }
      definition.min = value.min
    }
    if (value.max !== undefined) {
      if (!isFiniteNumber(value.max)) {
        throw new Error(`config.json: params.${key}.max 必须是有限数字`)
      }
      definition.max = value.max
    }
    if (
      definition.min !== undefined &&
      definition.max !== undefined &&
      definition.min > definition.max
    ) {
      throw new Error(`config.json: params.${key}.min 不能大于 max`)
    }
    if (isFiniteNumber(defaultValue)) {
      if (definition.min !== undefined && defaultValue < definition.min) {
        throw new Error(`config.json: params.${key}.default 不能小于 min`)
      }
      if (definition.max !== undefined && defaultValue > definition.max) {
        throw new Error(`config.json: params.${key}.default 不能大于 max`)
      }
    }
    if (value.step !== undefined) {
      if (!isFiniteNumber(value.step) || value.step <= 0) {
        throw new Error(`config.json: params.${key}.step 必须是大于 0 的有限数字`)
      }
      definition.step = value.step
    }
    if (value.precision !== undefined) {
      const precision = value.precision
      if (
        typeof precision !== 'number' ||
        !Number.isInteger(precision) ||
        precision < 0 ||
        precision > 6
      ) {
        throw new Error(`config.json: params.${key}.precision 必须是 0-6 的整数`)
      }
      definition.precision = precision
    }
    if (value.unit !== undefined) {
      if (typeof value.unit !== 'string') {
        throw new Error(`config.json: params.${key}.unit 必须是字符串`)
      }
      definition.unit = value.unit
    }
    if (type === 'angle' && definition.unit === undefined) {
      definition.unit = '°'
    }
  } else {
    for (const field of ['min', 'max', 'step', 'precision', 'unit'] as const) {
      if (value[field] !== undefined) {
        throw new Error(`config.json: params.${key}.${field} 仅适用于 number 或 angle`)
      }
    }
  }

  if (type === 'enum') {
    definition.options = normalizeOptions(key, value.options)
    if (!definition.options.some((option) => option.value === defaultValue)) {
      throw new Error(`config.json: params.${key}.default 必须是 options 中的值`)
    }
  } else if (value.options !== undefined) {
    throw new Error(`config.json: params.${key}.options 仅适用于 enum`)
  }

  return definition
}

function validateParams(value: unknown): Record<string, CustomEffectParamDefinition> | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    throw new Error('config.json: params 必须是对象')
  }

  const params: Record<string, CustomEffectParamDefinition> = {}
  for (const [key, param] of Object.entries(value)) {
    if (!key.trim()) {
      throw new Error('config.json: params 参数名不能为空')
    }
    if (key === '__proto__') throw new Error('config.json: 不支持参数名 __proto__')
    params[key] = normalizeParamDefinition(key, param)
  }
  return params
}

/** 从参数定义中提取 effectParams 默认值。 */
export function getCustomEffectParamDefaults(
  params: Record<string, CustomEffectParamDefinition> | undefined,
): Record<string, CustomEffectParamValue> | undefined {
  if (!params) return undefined
  const entries = Object.entries(params).filter(([, def]) => def.type !== 'subjectTrack')
  if (entries.length === 0) return undefined
  return Object.fromEntries(entries.map(([key, definition]) => [key, definition.default ?? '']))
}

export function getSubjectTrackParamKeys(params?: Record<string, CustomEffectParamDefinition>) {
  return Object.keys(params ?? {}).filter((key) => params?.[key].type === 'subjectTrack')
}

export function normalizeSubjectTrackBinding(value: unknown): SubjectTrackBinding | undefined {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (k) => !['clipId', 'subjectTrackId', 'positionSmoothing', 'sizeSmoothing'].includes(k),
    )
  )
    return
  const { clipId, subjectTrackId, positionSmoothing, sizeSmoothing } = value
  if (
    typeof clipId !== 'string' ||
    !clipId.trim() ||
    !validStrength(positionSmoothing) ||
    !validStrength(sizeSmoothing)
  )
    return
  const binding: SubjectTrackBinding = { clipId: clipId.trim(), positionSmoothing, sizeSmoothing }
  if ('subjectTrackId' in value) {
    if (typeof subjectTrackId !== 'string' || !subjectTrackId.trim()) return
    binding.subjectTrackId = subjectTrackId.trim()
  }
  return binding
}

/** 按参数定义限制范围并格式化。 */
export function coerceCustomEffectParamValue(
  definition: CustomEffectParamDefinition,
  value: unknown,
): CustomEffectParamValue | undefined {
  switch (definition.type) {
    case 'number':
    case 'angle': {
      const numeric = typeof value === 'number' ? value : Number(value)
      if (!Number.isFinite(numeric)) return undefined
      let result = numeric
      if (definition.min !== undefined) result = Math.max(definition.min, result)
      if (definition.max !== undefined) result = Math.min(definition.max, result)
      if (definition.precision !== undefined) {
        result = Number(result.toFixed(definition.precision))
      }
      return result
    }
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined
    case 'enum':
      return typeof value === 'string' &&
        definition.options?.some((option) => option.value === value)
        ? value
        : undefined
    case 'text':
      return typeof value === 'string' ? value : undefined
    case 'subjectTrack':
      return normalizeSubjectTrackBinding(value)
    case 'texture': {
      // 槽位值只做字符串归一化；「id 必须是存在的 video/image 片段」在时间轴上下文里校验。
      if (typeof value !== 'string') return undefined
      const trimmed = value.trim()
      return trimmed.length > 0 ? trimmed : ''
    }
  }
}

/** 校验并归一化效果包中的相对路径。 */
export function normalizeEffectPackagePath(path: string, label = 'path'): string {
  if (typeof path !== 'string' || !path.trim()) {
    throw new Error(`${label} 不能为空`)
  }

  const normalized = path.trim()
  if (normalized.startsWith('/') || /[\\:?#\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error(`${label} 必须是效果包内的相对路径: ${path}`)
  }

  const segments = normalized.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error(`${label} 不能包含空段、. 或 ..: ${path}`)
  }

  return segments.join('/')
}

/** 校验并归一化 config.json 的必填文件清单。 */
function normalizeFileList(value: unknown, entry: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error('config.json: files 必须是字符串数组')
  }
  if (value.length === 0) {
    throw new Error('config.json: files 不能为空数组')
  }

  const files: string[] = []
  const seen = new Set<string>()
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string') {
      throw new Error(`config.json: files[${index}] 必须是字符串`)
    }
    const normalized = normalizeEffectPackagePath(item, `config.json: files[${index}]`)
    if (normalized === 'config.json') throw new Error('config.json 由宿主隐式读取，不得列入 files')
    if (seen.has(normalized)) {
      throw new Error(`config.json: files 包含重复路径: ${normalized}`)
    }
    seen.add(normalized)
    files.push(normalized)
  }

  if (!seen.has(entry)) {
    throw new Error('config.json: entry 必须包含在 files 中')
  }
  return files
}

/** 所有入口共用 v3 清单校验。 */
export function validateCustomEffectConfig(value: unknown): CustomEffectConfig {
  if (!isRecord(value)) {
    throw new Error('config.json 必须包含对象')
  }

  if (value.schemaVersion !== 3) {
    const version = JSON.stringify(value.schemaVersion) ?? '缺失'
    throw new Error(
      `config.json: schemaVersion 必须为 3（检测到 ${version}）。仅支持 JavaScript v3`,
    )
  }

  const rawEntry = value.entry === undefined ? 'main.js' : value.entry
  if (typeof rawEntry !== 'string') throw new Error('config.json: entry 必须是非空字符串')
  const entry = normalizeEffectPackagePath(rawEntry, 'config.json: entry')
  if (!entry.endsWith('.js')) {
    throw new Error('config.json: entry 必须是 .js 文件')
  }

  const files = normalizeFileList(value.files, entry)
  const params = validateParams(value.params)
  return {
    schemaVersion: 3,
    entry,
    files,
    ...(params !== undefined ? { params } : {}),
  }
}

export function parseCustomEffectConfig(source: string): CustomEffectConfig {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch (error) {
    throw new Error(
      `config.json 不是有效 JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  return validateCustomEffectConfig(parsed)
}

import { frame as nonnegativeInteger } from './frames'
import { runErrorCodes, type RunFailure, type RunOutput } from './sdk.generated'

/** 仅依赖协议数据，供脚本边界、聊天历史和独立评估程序共用。 */
function fields(value: unknown, allowed: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).every((key) => allowed.includes(key))
  )
}

function positive(value: unknown) {
  return nonnegativeInteger(value) && value > 0
}

function validFrames(value: unknown) {
  if (!Array.isArray(value) || value.length > 8) return false
  for (const item of value) {
    if (
      !fields(item, ['file', 'line', 'functionName', 'column', 'snippet']) ||
      typeof item.file !== 'string' ||
      !positive(item.line) ||
      typeof item.functionName !== 'string' ||
      (item.column !== undefined && !positive(item.column)) ||
      (item.snippet !== undefined && typeof item.snippet !== 'string')
    )
      return false
  }
  return true
}

function validDetails(value: unknown) {
  return (
    fields(value, ['argument', 'path', 'trackId', 'clipId', 'property', 'frame']) &&
    Object.entries(value).every(([key, v]) =>
      key === 'frame' ? nonnegativeInteger(v) : typeof v === 'string',
    )
  )
}

const optionalStrings = ['tool', 'subcallId', 'parameter', 'expected']
const failureFields = [
  'code',
  'message',
  'line',
  'frames',
  'details',
  'received',
  ...optionalStrings,
]

export function validRunFailure(value: unknown): value is RunFailure {
  if (!fields(value, failureFields)) return false
  const { code, message, line, frames, details, received } = value
  return (
    typeof code === 'string' &&
    runErrorCodes.includes(code) &&
    typeof message === 'string' &&
    (line === undefined || positive(line)) &&
    (frames === undefined || validFrames(frames)) &&
    (details === undefined || validDetails(details)) &&
    optionalStrings.every((key) => value[key] === undefined || typeof value[key] === 'string') &&
    (received == null ||
      typeof received === 'string' ||
      typeof received === 'boolean' ||
      Number.isFinite(received))
  )
}

function validShown(value: unknown) {
  if (!Array.isArray(value)) return false
  let image = 0
  for (const item of value) {
    if (item?.type === 'image') {
      if (!fields(item, ['type', 'attachmentIndex']) || item.attachmentIndex !== image++)
        return false
    } else if (
      !fields(item, ['type', 'text']) ||
      item.type !== 'text' ||
      typeof item.text !== 'string'
    )
      return false
  }
  return true
}

function validRunOutput(value: unknown, success?: boolean): value is RunOutput {
  if (!fields(value, ['shown', 'scriptPath', 'revision', 'subcalls', 'failure'])) return false
  const { shown, scriptPath, revision, subcalls, failure } = value
  return (
    (success === undefined || success === (failure === undefined)) &&
    (failure === undefined || validRunFailure(failure)) &&
    (scriptPath === undefined || (typeof scriptPath === 'string' && scriptPath.startsWith('/'))) &&
    (revision === undefined || (scriptPath !== undefined && typeof revision === 'string')) &&
    fields(subcalls, ['succeeded', 'failed']) &&
    nonnegativeInteger(subcalls.succeeded) &&
    nonnegativeInteger(subcalls.failed) &&
    validShown(shown)
  )
}

/** 只解析本版结构化结果，文本错误和附件可用性由消息所在层处理。 */
export function parseRunOutput(text: string, toolSuccess?: boolean): RunOutput | null {
  try {
    const value: unknown = JSON.parse(text)
    return validRunOutput(value, toolSuccess) ? value : null
  } catch {
    return null
  }
}

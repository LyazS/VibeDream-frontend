import type { NumericArray, Pixels } from '@/core/asset/files'
import { localSignatures, type LocalMethod } from './computeManifest'
import {
  signatures,
  type RunFailure,
  type Sdk,
  type JsonObject,
  type ArgumentIssue,
} from './sdk.generated'

// 与 guest.js 注册的顶层名称一致。权限只影响本轮可调用的方法，不改变全局绑定。
export const sdkSignatures = {
  ...Object.fromEntries(
    Object.entries(signatures).map(([name, { min, max }]) => [name, { min, max }]),
  ),
  ...localSignatures,
}
export const sdkGlobalNames: ReadonlySet<string> = new Set([
  ...Object.keys(sdkSignatures).map((key) => key.split('.')[0]!),
  'options',
])

export type HostMethod = Exclude<keyof Sdk, 'outputText' | 'help'>
export type Authorize = (name: HostMethod | LocalMethod) => boolean
export type Request = {
  name: HostMethod
  args: unknown[]
  /** clip.remove 按列表顺序传编号，其余调用按参数位置传递快照身份。 */
  refs: (number | null)[]
  timeline?: boolean
  pixels?: Pixels
  array?: NumericArray
  stream?: { id: string; action: 'next' | 'return' }
  writer?: { id: string; action: 'write' | 'close' | 'abort' }
}
/** 最后一帧或失败收尾后同步关闭状态。仅用于内部句柄，不写入脚本结果。 */
export type Response = { closed?: true } & (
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
)
export interface CapabilitySnapshot {
  readonly version: string
  readonly methods: readonly (HostMethod | LocalMethod)[]
  readonly image: readonly string[]
  readonly video: readonly string[]
}
export type Execution = {
  source: string
  filename: string
  options: JsonObject
  deadline: number
  capabilities: CapabilitySnapshot
}
export type Completion = {
  failure?: RunFailure
}
export type ToWorker =
  | { type: 'run'; generation: number; input: Execution }
  | { type: 'reply'; generation: number; id: number; response: Response }
export type FromWorker = { generation: number } & (
  | { type: 'call'; id: number; request: Request }
  | { type: 'text'; text: string }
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
